"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useId, useState, type FormEvent } from "react";

import { api } from "@/lib/client";
import { USE_MOCKS } from "@/lib/config";
import { ApiError, toProblem } from "@/lib/problem";

import { Button, ProblemAlert, Spinner } from "./ui";

type Mode = "login" | "signup";

/** Only same-app relative paths are allowed as a post-login redirect (no open redirect). */
function safeNext(next: string | null): string {
  return next && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") ? next : "/";
}

export function AuthForm({ mode }: { mode: Mode }) {
  const router = useRouter();
  const params = useSearchParams();
  const ids = { email: useId(), password: useId(), name: useId(), hint: useId() };
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  const fields = error?.fieldErrors() ?? {};
  // FastAPI's OAuth2 form names the email field `username`.
  const emailError = fields.email ?? fields.username;
  const passwordError = fields.password;
  const nameError = fields.display_name;
  // Field-level problems are shown next to the field; the banner carries the rest.
  const banner = error && !(error.status === 422 && (emailError || passwordError || nameError)) ? error : null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === "signup") {
        await api.signup({ email: email.trim(), password, display_name: displayName.trim() || null });
      }
      await api.login(email.trim(), password);
      router.replace(safeNext(params.get("next")));
      router.refresh();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err
          : new ApiError(toProblem(0, { code: "client_error", title: "Something went wrong", detail: String(err) })),
      );
    } finally {
      setBusy(false);
    }
  };

  const input =
    "min-h-11 w-full rounded-md border border-control bg-surface px-3 py-2 text-fg aria-[invalid=true]:border-bad";

  return (
    <div className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-4 py-10">
      <p className="font-bold">
        Citizen Services Helpdesk{" "}
        <span lang="ur" className="font-normal text-muted" style={{ lineHeight: 1.7 }}>
          شہری خدمات
        </span>
      </p>
      <h1 className="mt-4 text-2xl font-bold">{mode === "login" ? "Sign in" : "Create an account"}</h1>
      <p className="mt-2 text-muted">
        {mode === "login"
          ? "Signing in is optional. You can ask questions without an account. Sign in to keep the documents you upload available on every device."
          : "An account is optional. Create an account to keep the documents you upload available on every device."}
      </p>
      <p className="mt-3">
        <Link href="/" className="text-accent underline underline-offset-4">
          Continue without an account
        </Link>
      </p>
      {USE_MOCKS && (
        <p className="mt-3 border-s-[3px] border-warn bg-warn/10 px-3 py-2">
          Mock mode: any email and password signs in. Use <code>wrong-password</code> to see a 401, or sign up with{" "}
          <code>taken@example.com</code> to see a 409.
        </p>
      )}

      <form onSubmit={submit} noValidate className="mt-6 flex flex-col gap-4 border-t border-border pt-6">
        <div aria-live="assertive">{banner && <ProblemAlert error={banner} />}</div>

        {mode === "signup" && (
          <div className="flex flex-col gap-1">
            <label htmlFor={ids.name} className="font-bold">
              Display name <span className="font-normal text-muted">(optional)</span>
            </label>
            <input
              id={ids.name}
              dir="auto"
              value={displayName}
              maxLength={80}
              autoComplete="nickname"
              onChange={(e) => setDisplayName(e.target.value)}
              aria-invalid={!!nameError || undefined}
              aria-describedby={nameError ? `${ids.name}-err` : undefined}
              className={input}
            />
            {nameError && (
              <p id={`${ids.name}-err`} className="text-bad">
                {nameError}
              </p>
            )}
          </div>
        )}

        <div className="flex flex-col gap-1">
          <label htmlFor={ids.email} className="font-bold">
            Email
          </label>
          <input
            id={ids.email}
            type="email"
            required
            value={email}
            autoComplete="email"
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={!!emailError || undefined}
            aria-describedby={emailError ? `${ids.email}-err` : undefined}
            className={input}
          />
          {emailError && (
            <p id={`${ids.email}-err`} className="text-bad">
              {emailError}
            </p>
          )}
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor={ids.password} className="font-bold">
            Password
          </label>
          <input
            id={ids.password}
            type="password"
            required
            value={password}
            minLength={mode === "signup" ? 10 : undefined}
            maxLength={128}
            autoComplete={mode === "login" ? "current-password" : "new-password"}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={!!passwordError || undefined}
            aria-describedby={[mode === "signup" ? ids.hint : "", passwordError ? `${ids.password}-err` : ""].filter(Boolean).join(" ") || undefined}
            className={input}
          />
          {mode === "signup" && (
            <p id={ids.hint} className="text-sm text-muted">
              Use at least 10 characters.
            </p>
          )}
          {passwordError && (
            <p id={`${ids.password}-err`} className="text-bad">
              {passwordError}
            </p>
          )}
        </div>

        <Button type="submit" variant="primary" disabled={busy} className="w-full">
          {busy ? <Spinner small label={mode === "login" ? "Signing in…" : "Creating account…"} /> : mode === "login" ? "Sign in" : "Create account"}
        </Button>
      </form>

      <p className="mt-6 text-muted">
        {mode === "login" ? (
          <>
            New here?{" "}
            <Link href="/signup" className="text-accent underline underline-offset-4">
              Create an account
            </Link>
          </>
        ) : (
          <>
            Already have an account?{" "}
            <Link href="/login" className="text-accent underline underline-offset-4">
              Sign in
            </Link>
          </>
        )}
      </p>
    </div>
  );
}
