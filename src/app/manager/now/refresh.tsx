"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";

// Re-fetch the page's data on a timer (the live board).
export function Refresh({ seconds }: { seconds: number }) {
  const router = useRouter();
  useEffect(() => {
    const id = setInterval(() => router.refresh(), seconds * 1000);
    return () => clearInterval(id);
  }, [router, seconds]);
  return null;
}
