import { after, NextResponse } from "next/server";
import { z } from "zod";
import { hashSync } from "bcryptjs";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { ensureSchema } from "@/lib/ensure-schema";
import { PREFECTURES } from "@/lib/constants";
import { generateToken } from "@/lib/tokens";
import { sendEmailVerificationEmail } from "@/lib/email";
import { checkRateLimit, getClientIp, rateLimitResponse } from "@/lib/rate-limit";
import { trackEvent } from "@/lib/track";
import { awardSignupBonus } from "@/lib/points";

const registerSchema = z.object({
  name: z.string().trim().min(1, "氏名は必須です。").max(100, "氏名は100文字以内で入力してください。"),
  // users.email は VARCHAR(255)。超えると作成時に 500 になっていた
  email: z.string().trim().toLowerCase().email("有効なメールアドレスを入力してください。").max(255, "メールアドレスが長すぎます。"),
  password: z.string().min(8, "パスワードは8文字以上で入力してください。").max(200, "パスワードが長すぎます。"),
  prefecture: z.enum(PREFECTURES, "有効な都道府県を選択してください。"),
  birthDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "生年月日は YYYY-MM-DD 形式で入力してください。"),
  termsAccepted: z.literal(true, {
    message: "利用規約への同意が必要です。",
  }),
});

/**
 * 18 歳以上か (日本時間の今日で判定)。
 * 以前はサーバー (UTC) の日付で判定していたため、18 歳の誕生日の 0:00〜8:59 (JST) に
 * 登録すると 18 歳未満として断られていた。
 */
function isAtLeast18(birthDate: string): boolean {
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date()); // YYYY-MM-DD
  const cutoff = `${Number(today.slice(0, 4)) - 18}${today.slice(4)}`;
  return birthDate <= cutoff;
}

/** 実在する日付か (2000-02-31 のように繰り上がる日付を弾く)。 */
function isRealDate(ymd: string): boolean {
  const d = new Date(`${ymd}T00:00:00Z`);
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === ymd;
}

// メール確認トークンの有効期限: 24 時間
const VERIFICATION_TOKEN_EXPIRY_MS = 24 * 60 * 60 * 1000;

export async function POST(request: Request) {
  // レート制限: 同一 IP から 15 分間に 5 回まで
  const rl = checkRateLimit({
    key: `register:${getClientIp(request)}`,
    limit: 5,
    windowMs: 15 * 60 * 1000,
  });
  if (!rl.allowed) return rateLimitResponse(rl);

  try {
    const body = await request.json();
    const parsed = registerSchema.safeParse(body);

    if (!parsed.success) {
      const firstError = parsed.error.issues[0]?.message ?? "入力内容に誤りがあります。";
      return NextResponse.json({ error: firstError }, { status: 400 });
    }

    const { name, email, password, prefecture, birthDate } = parsed.data;

    const birthDateObj = new Date(birthDate);
    if (!isRealDate(birthDate) || birthDate < "1900-01-01") {
      return NextResponse.json(
        { error: "生年月日の形式が正しくありません。" },
        { status: 400 }
      );
    }
    if (!isAtLeast18(birthDate)) {
      return NextResponse.json(
        { error: "ご利用は 18 歳以上の方に限らせていただいております。" },
        { status: 400 }
      );
    }

    // API のみのルートは layout.tsx の fire-and-forget self-heal を経由しないため、
    // 新規カラム未反映のまま prisma.user.* を叩いて P2022 になることがある。
    await ensureSchema();

    const existing = await prisma.user.findUnique({
      where: { email },
      select: { id: true },
    });
    if (existing) {
      return NextResponse.json(
        { error: "このメールアドレスは既に登録されています。" },
        { status: 409 }
      );
    }

    const passwordHash = hashSync(password, 12);
    const verificationToken = generateToken();
    const verificationTokenExpiry = new Date(
      Date.now() + VERIFICATION_TOKEN_EXPIRY_MS
    );

    const user = await prisma.user.create({
      data: {
        name,
        email,
        passwordHash,
        prefecture,
        birthDate: birthDateObj,
        verificationToken,
        verificationTokenExpiry,
        termsAcceptedAt: new Date(),
      },
      select: { id: true },
    });

    // 13.4 独自イベントトラッキング
    after(() =>
      trackEvent({
        name: "register_complete",
        userId: user.id,
        payload: { prefecture, authProvider: "email" },
      })
    );

    // ポイント制度: 初回登録ボーナス（1 回のみ・日次上限の対象外）。失敗は握りつぶす。
    // void のままだと Vercel では応答後に関数が止まり、付与が落ちることがあるので待つ
    // (ウィザード登録・OAuth 登録と同じ)。
    await awardSignupBonus(user.id).catch((e) => {
      console.warn(
        `[points] signup bonus failed: ${e instanceof Error ? e.message : e}`
      );
    });

    try {
      await sendEmailVerificationEmail(email, verificationToken);
    } catch (error) {
      console.error("[register] Failed to send verification email:", error);
      // メール送信失敗時もユーザー作成は完了させる（再送機能で復旧可能にする）
    }

    return NextResponse.json(
      {
        success: true,
        message:
          "登録が完了しました。メールアドレスの確認用リンクを送信しましたのでご確認ください。",
      },
      { status: 201 }
    );
  } catch (error) {
    console.error("Registration error:", error);
    // 二重クリック / 複数タブの同時送信で create が競合 (P2002)
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      return NextResponse.json(
        { error: "このメールアドレスは既に登録されています。" },
        { status: 409 }
      );
    }
    return NextResponse.json(
      { error: "サーバーエラーが発生しました。" },
      { status: 500 }
    );
  }
}
