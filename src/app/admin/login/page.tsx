import { getHubLoginUrl, isHubSsoEnabled } from "@/lib/hub-sso";
import { AdminLoginForm } from "./admin-login-form";

export const dynamic = "force-dynamic";

/** ハブからのログイン (/api/admin/hub-login) に失敗して戻ってきたときの案内 */
const HUB_ERROR_MESSAGES: Record<string, string> = {
  HUB_EXPIRED:
    "ハブからのログインの有効期限が切れました。もう一度ハブから開いてください。",
  HUB_INVALID:
    "ハブからのログインを確認できませんでした。もう一度ハブから開いてください。",
  HUB_UNAVAILABLE:
    "ハブからのログインは現在利用できません。メールアドレスとパスワードでログインしてください。",
  RATE_LIMITED:
    "試行回数が多すぎます。しばらく待ってからお試しください。",
};

type Props = {
  searchParams: Promise<{ error?: string | string[] }>;
};

export default async function AdminLoginPage({ searchParams }: Props) {
  const { error } = await searchParams;
  const code = typeof error === "string" ? error : "";
  // 既知のコードだけを文言に変える (クエリの文字列をそのまま画面に出さない)
  const initialError = Object.hasOwn(HUB_ERROR_MESSAGES, code)
    ? HUB_ERROR_MESSAGES[code]
    : "";

  return (
    <AdminLoginForm
      hubLoginUrl={isHubSsoEnabled() ? getHubLoginUrl() : null}
      initialError={initialError}
    />
  );
}
