import { Logo } from "../logo.tsx";
import { Suspense } from "react";
import { PasswordForm } from "./password-form.tsx";
import { Illustration } from "./illustration.tsx";

const ERRORS: Record<string, string> = {
  unknown: "That Google account isn't on the list yet. Ask your manager to add your email, then try again.",
  google: "Google sign-in didn't finish. Try again with a Gmail or work Google account.",
  setup: "Google sign-in isn't set up on this server yet.",
};

export default function LoginPage({ searchParams }: PageProps<"/login">) {
  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-10 text-ink">
      {/* Wide screens: the form and a drawing side by side. Phones: a short banner of it above the form. */}
      <div className="glass grid w-full max-w-md overflow-hidden rounded-3xl lg:max-w-5xl lg:grid-cols-2">
      <Illustration banner />
      <div className="flex flex-col justify-center p-8 lg:px-14">
        <Logo className="mb-6 w-60" />
        <h1 className="text-3xl font-bold">Sign in</h1>
        <p className="text-ink-2">Timesheet</p>
        <Suspense fallback={null}><Problem searchParams={searchParams} /></Suspense>
        {/* A plain link: this must never be prefetched, it starts a sign-in. */}
        <a href="/api/auth/google" className="mt-8 flex h-12 w-full items-center justify-center gap-3 rounded-full bg-pine text-lg font-semibold text-white">
          <GoogleG /> Sign in with Google
        </a>
        <hr className="my-8 border-line" />
        <PasswordForm />
      </div>
      <Illustration />
      </div>
    </main>
  );
}

async function Problem({ searchParams }: Pick<PageProps<"/login">, "searchParams">) {
  const { error } = await searchParams;
  const text = typeof error === "string" ? ERRORS[error] : undefined;
  return text ? <p role="alert" className="mt-4 rounded-2xl bg-flag-bg px-4 py-3 font-semibold text-flag">{text}</p> : null;
}

const GoogleG = () => (
  <span aria-hidden className="grid size-7 place-items-center rounded-full bg-white">
    <svg viewBox="0 0 48 48" className="size-4.5">
      <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.2C12.4 13.7 17.7 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.5 24.6c0-1.6-.1-3.1-.4-4.6H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.7 6c4.5-4.2 6.9-10.3 6.9-17.6z" />
      <path fill="#FBBC05" d="M10.5 28.6a14.5 14.5 0 0 1 0-9.2l-7.9-6.2a24 24 0 0 0 0 21.6l7.9-6.2z" />
      <path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.7-6c-2.2 1.5-4.9 2.3-8.2 2.3-6.3 0-11.6-4.2-13.5-9.9l-7.9 6.2C6.5 42.6 14.6 48 24 48z" />
    </svg>
  </span>
);
