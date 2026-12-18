"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { api, ApiError, setAccessToken } from "@/lib/api";

export default function ResetPasswordPage({
  params,
}: {
  params: { token: string };
}) {
  const router = useRouter();
  const [info, setInfo] = useState<{ name: string; email: string } | null>(
    null,
  );
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [invalid, setInvalid] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    api<{ name: string; email: string }>(`/auth/reset-password/${params.token}`)
      .then(setInfo)
      .catch((err) =>
        setInvalid(
          err instanceof ApiError
            ? err.message
            : "Sem conexão. Tente novamente.",
        ),
      );
  }, [params.token]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (password !== confirm) {
      setError("A confirmação não é igual à senha.");
      return;
    }
    setLoading(true);
    try {
      const { access_token } = await api<{ access_token: string }>(
        `/auth/reset-password/${params.token}`,
        { method: "POST", body: JSON.stringify({ password }) },
      );
      setAccessToken(access_token);
      router.replace("/painel");
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Sem conexão. Tente novamente.",
      );
      setLoading(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center px-4 py-12">
      <p className="eyebrow">EVENTMER</p>
      <h1 className="mb-1 text-3xl font-normal leading-tight text-strong">
        Criar nova senha
      </h1>
      {invalid ? (
        <Card className="mt-4 space-y-3">
          <p className="text-fg">{invalid}</p>
          <Link
            href="/esqueci-senha"
            className="block font-semibold text-primary underline"
          >
            Pedir um novo link
          </Link>
          <Link href="/login" className="block text-sm text-muted underline">
            Ir para o login
          </Link>
        </Card>
      ) : !info ? (
        <p className="text-muted">Verificando o link…</p>
      ) : (
        <>
          <p className="mb-6 text-muted">
            Nova senha para <strong className="text-fg">{info.email}</strong>.
          </p>
          <Card>
            <form onSubmit={onSubmit} className="space-y-4">
              {/* Ajuda o gerenciador de senhas a atualizar a senha da conta certa. */}
              <input
                type="email"
                name="username"
                autoComplete="username"
                value={info.email}
                readOnly
                hidden
              />
              <Input
                label="Nova senha"
                type="password"
                hint="Mínimo de 8 caracteres."
                required
                minLength={8}
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <Input
                label="Confirmar nova senha"
                type="password"
                required
                minLength={8}
                autoComplete="new-password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
              />
              {error && (
                <p
                  role="alert"
                  className="rounded-xl bg-danger/10 px-4 py-3 text-sm text-danger"
                >
                  {error}
                </p>
              )}
              <Button type="submit" block loading={loading}>
                Salvar e entrar
              </Button>
            </form>
          </Card>
        </>
      )}
    </main>
  );
}
