"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ApiError, login, refreshSession } from "@/lib/api";

const EMAIL_KEY = "eventmer:email";

/** Só o e-mail é lembrado neste aparelho. A senha nunca é guardada pelo site: quem a guarda é o
 * gerenciador de senhas do celular ou do navegador, que preenche os campos sozinho. */
function savedEmail(): string {
  try {
    return window.localStorage.getItem(EMAIL_KEY) ?? "";
  } catch {
    return "";
  }
}

function rememberEmail(email: string | null) {
  try {
    if (email) window.localStorage.setItem(EMAIL_KEY, email);
    else window.localStorage.removeItem(EMAIL_KEY);
  } catch {
    // navegação privada ou armazenamento bloqueado: segue sem lembrar
  }
}

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    const saved = savedEmail();
    if (saved) setEmail(saved);
    // Quem já está conectado (a sessão dura 14 dias) vai direto para o painel.
    refreshSession().then((ok) => {
      if (ok) router.replace("/painel");
      else setChecking(false);
    });
  }, [router]);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError(null);
    setLoading(true);
    try {
      const typed = String(form.get("email")).trim();
      await login(typed, String(form.get("password")));
      rememberEmail(remember ? typed : null);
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
      <p className="mb-2 eyebrow">EVENTMER</p>
      <h1 className="mb-6 text-3xl font-normal leading-tight text-strong">
        Entrar no painel
      </h1>
      {checking ? (
        <p className="text-muted">Verificando se você já está conectado…</p>
      ) : (
        <Card>
          <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
            <Input
              label="E-mail"
              name="email"
              type="email"
              inputMode="email"
              autoComplete="username"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
            <Input
              label="Senha"
              name="password"
              type="password"
              autoComplete="current-password"
              required
            />
            <label className="flex cursor-pointer items-center gap-3">
              <input
                type="checkbox"
                checked={remember}
                onChange={(e) => setRemember(e.target.checked)}
                className="size-5 shrink-0 accent-[rgb(var(--rgb-brand))]"
              />
              <span className="text-sm text-soft">
                Lembrar meu e-mail neste aparelho
              </span>
            </label>
            {error && (
              <p
                role="alert"
                className="rounded-xl bg-danger/10 px-4 py-3 text-sm text-danger"
              >
                {error}
              </p>
            )}
            <Button type="submit" block loading={loading}>
              Entrar
            </Button>
            <Link
              href={`/esqueci-senha${email ? `?email=${encodeURIComponent(email)}` : ""}`}
              className="text-center text-sm font-semibold text-primary underline-offset-2 hover:underline"
            >
              Esqueci minha senha
            </Link>
          </form>
        </Card>
      )}
    </main>
  );
}
