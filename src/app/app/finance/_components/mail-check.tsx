"use client";
import { RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { checkMailNow } from "../automation/actions";
export function MailCheck() {
  const router = useRouter();
  const [waiting, setWaiting] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!waiting) return;
    const interval = setInterval(() => router.refresh(), 5000);
    const timer = setTimeout(() => setWaiting(false), 30000);
    return () => {
      clearInterval(interval);
      clearTimeout(timer);
    };
  }, [waiting, router]);
  return (
    <div className="space-y-1">
      <Button
        className="min-h-11"
        variant="outline"
        disabled={pending || waiting}
        onClick={() =>
          start(async () => {
            const result = await checkMailNow();
            setError(result.ok ? "" : result.error);
            setWaiting(result.ok);
          })
        }
      >
        <RefreshCw className={pending ? "animate-spin" : ""} />
        {waiting ? "Check requested" : "Check now"}
      </Button>
      {!waiting ? (
        <p className="text-xs text-muted-foreground">
          Runs all enabled rules, including automatic confirmations.
        </p>
      ) : null}
      {waiting ? (
        <p role="status" className="text-xs text-muted-foreground">
          Refreshing for 30 seconds. Imports may take longer.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
