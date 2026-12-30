import type { ReactNode } from "react";
import { Forget } from "./ui.tsx";

// Next keeps a manager page we left mounted but hidden, typed drafts included. Coming back must show what's saved, never an
// unsaved draft (or a PIN or setup code shown once): the page starts fresh whenever it's left. The templates here and in
// employees/ wrap every manager page (a template sits inside each page's hidden boundary).
export default function Template({ children }: { children: ReactNode }) {
  return <Forget>{children}</Forget>;
}
