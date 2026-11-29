import { AppShell } from "@/components/AppShell";
import { SessionProvider } from "@/components/Session";

// App area. No sign-in is required: `src/proxy.ts` gives a first-time visitor a private guest
// session. The backend validates the token on every API call.
export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <SessionProvider>
      <AppShell>{children}</AppShell>
    </SessionProvider>
  );
}
