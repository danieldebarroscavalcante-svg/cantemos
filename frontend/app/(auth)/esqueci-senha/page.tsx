"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { api, ApiError } from "@/lib/api";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    // Traz o e-mail que a pessoa já digitou no login, se houver.
    const fromLogin = new URLSearchParams(window.location.search).get("email");
    if (fromLogin) setEmail(fromLogin);
  }, []);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const { detail } = await api<{ detail: string }>(
        "/auth/forgot-password",
        { method: "POST", body: JSON.stringify({ email: email.trim() }) },
      );
      setSent(detail);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Sem conexão. Tente novamente.",
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center px-4 py-12">
      <p className="mb-2 eyebrow">EVENTMER</p>
      <h1 className="mb-2 text-3xl font-normal leading-tight text-strong">
        Esqueci minha senha
      </h1>
      <p className="mb-6 text-muted">
        Informe o e-mail do seu acesso. Enviamos um link para você criar uma
        nova senha.
      </p>
      {sent ? (
        <Card role="status" className="space-y-3 border-success/40">
          <p className="font-bold">Confira o seu e-mail</p>
          <p className="text-soft">{sent}</p>
          <p className="text-sm text-muted">
            Não chegou? Veja a caixa de spam e espere alguns minutos antes de
            pedir de novo.
          </p>
          <Link
            href="/login"
            className="inline-block font-semibold text-primary underline-offset-2 hover:underline"
          >
            Voltar para o login
          </Link>
        </Card>
      ) : (
        <Card>
          <form onSubmit={onSubmit} className="flex flex-col gap-4">
            <Input
              label="E-mail"
              type="email"
              inputMode="email"
              autoComplete="username"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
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
              Enviar link
            </Button>
            <Link
              href="/login"
              className="text-center text-sm font-semibold text-primary underline-offset-2 hover:underline"
            >
              Voltar para o login
            </Link>
          </form>
        </Card>
      )}
    </main>
  );
}
