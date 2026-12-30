import { PasswordForm } from "./password-form.tsx";

export default function AccountPage() {
  return (
    <main className="w-full px-10 py-8">
      <h1 className="text-3xl font-bold">Change password</h1>
      <p className="mt-2 text-ink-2">You need your current password. Other computers signed in as you are signed out.</p>
      <PasswordForm />
    </main>
  );
}
