import { ChartNoAxesColumn } from "lucide-react";
import { IconTile } from "@/components/brand/primitives";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { siteSettings } from "@/lib/site-settings";

/** What analytics link to the account; nothing on installs that link nothing. */
export async function UsageAnalyticsCard() {
  const { analytics, privacyUrl } = await siteSettings();
  if (!analytics?.linksPeople) return null;
  return (
    <Card>
      <CardHeader className="flex items-start gap-3">
        <IconTile icon={ChartNoAxesColumn} tone="indigo" />
        <div className="min-w-0 space-y-1">
          <CardTitle>Usage analytics</CardTitle>
          <CardDescription>
            While you’re signed in, your use of Finance may be linked to your
            account: the pages you open, the buttons you click, your device and
            your approximate location. It helps us improve the app, and it’s
            deleted with your account.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="space-y-2 text-sm text-muted-foreground">
        <p>
          We don’t collect your amounts, merchants, accounts or transactions.
        </p>
        {privacyUrl ? (
          <a
            href={privacyUrl}
            className="font-medium text-foreground underline underline-offset-4"
          >
            Privacy policy
          </a>
        ) : null}
      </CardContent>
    </Card>
  );
}
