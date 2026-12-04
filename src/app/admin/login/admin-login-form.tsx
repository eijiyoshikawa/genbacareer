"use client";

import { useState } from "react";
import { signIn } from "next-auth/react";
import { PasswordInput } from "@/components/auth/password-input";

type Props = {
  /** ハブ側の入口 URL。ハブからのログインが無効 (秘密が未設定) なら null */
  hubLoginUrl: string | null;
  /** ハブからのログインに失敗して戻ってきたときの案内 */
  initialError: string;
};

export function AdminLoginForm({ hubLoginUrl, initialError }: Props) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState(initialError);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);

    try {
      const result = await signIn("admin-credentials", {
        email,
        password,
        redirect: false,
      });

      if (result?.error) {
        setError("認証に失敗しました。");
      } else if (result?.ok) {
        window.location.href = "/admin";
      }
    } catch {
      setError("ログイン中にエラーが発生しました。");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-gray-900 px-4 py-12">
      <div className="w-full max-w-md">
        <div className="bg-white p-8 shadow-lg">
          <h1 className="mb-6 text-center text-xl font-semibold text-gray-900">
            ゲンバキャリア 管理画面
          </h1>

          {error && (
            <div role="alert" className="mb-4 bg-red-50 p-3 text-sm text-red-600">
              {error}
            </div>
          )}

          {hubLoginUrl && (
            <div className="mb-6">
              <a
                href={hubLoginUrl}
                className="block w-full border border-gray-900 px-4 py-2.5 text-center text-sm font-semibold text-gray-900 hover:bg-gray-50"
              >
                LET 経営ハブからログイン
              </a>
              <p className="mt-2 text-xs leading-relaxed text-gray-500">
                ハブ（hub.let-inc.net）にログイン済みなら、そのまま管理画面に入れます。
              </p>
              <div className="mt-6 flex items-center gap-3 text-xs text-gray-400">
                <span className="h-px flex-1 bg-gray-200" />
                または、メールアドレスとパスワードで
                <span className="h-px flex-1 bg-gray-200" />
              </div>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="admin-email"
                className="block text-sm font-medium text-gray-700"
              >
                メールアドレス
              </label>
              <input
                id="admin-email"
                type="email"
                required
                autoComplete="username"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="mt-1 block w-full border border-gray-300 px-3 py-2 text-gray-900 placeholder-gray-400 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
              />
            </div>

            <div>
              <label
                htmlFor="admin-password"
                className="block text-sm font-medium text-gray-700"
              >
                パスワード
              </label>
              <PasswordInput
                id="admin-password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full bg-gray-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {loading ? "認証中..." : "ログイン"}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
