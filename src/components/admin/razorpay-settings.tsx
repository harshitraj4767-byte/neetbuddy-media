import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Copy, KeyRound, Loader2, RefreshCw, ShieldCheck, Wallet, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";

type Status = { key_id: string; has_secret: boolean; secret_hint: string; mode: "live" | "test" | ""; updated_at: string | null };
type Payment = {
  id: string; kind: string; item_title: string | null; amount_paise: number; status: string;
  rzp_order_id: string | null; rzp_payment_id: string | null; created_at: string; paid_at: string | null; email: string | null;
};

async function call(action: string, payload?: Record<string, unknown>) {
  const res = await fetch(`/api/admin.php?action=${action}`, {
    method: payload ? "POST" : "GET",
    credentials: "include",
    headers: payload ? { "Content-Type": "application/json" } : undefined,
    body: payload ? JSON.stringify({ action, ...payload }) : undefined,
  });
  const d = await res.json().catch(() => ({ error: `Request failed (${res.status})` }));
  if (!res.ok || d?.error) throw new Error(d?.error ?? `Request failed (${res.status})`);
  return d;
}

/** Admin → App Management → Razorpay Gateway */
export function RazorpaySettings() {
  const [status, setStatus] = useState<Status | null>(null);
  const [keyId, setKeyId] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState<"" | "save" | "test" | "clear">("");
  const [payments, setPayments] = useState<Payment[] | null>(null);

  const webhookUrl = typeof window !== "undefined" ? `${window.location.origin}/api/public/razorpay-webhook` : "";

  const load = useCallback(async () => {
    try {
      const d = await call("razorpay_status");
      setStatus(d.razorpay);
      setKeyId(d.razorpay?.key_id ?? "");
    } catch (e: any) {
      toast.error(e.message);
    }
    try {
      const p = await call("razorpay_payments");
      setPayments(p.payments ?? []);
    } catch {
      setPayments([]);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const sameKey = !!status?.has_secret && keyId.trim() === status.key_id;
  const mode = keyId.startsWith("rzp_live_") ? "live" : keyId.startsWith("rzp_test_") ? "test" : "";

  async function save() {
    setBusy("save");
    try {
      const d = await call("save_razorpay", { key_id: keyId.trim(), key_secret: secret.trim() });
      setStatus(d.razorpay);
      setSecret("");
      toast.success(d.message);
    } catch (e: any) { toast.error(e.message); } finally { setBusy(""); }
  }
  async function test() {
    setBusy("test");
    try { const d = await call("test_razorpay", {}); toast.success(d.message); }
    catch (e: any) { toast.error(e.message); } finally { setBusy(""); }
  }
  async function clear() {
    if (!confirm("Remove the saved Razorpay keys? Checkout will stop working until new keys are saved.")) return;
    setBusy("clear");
    try { await call("clear_razorpay", {}); setStatus(null); setKeyId(""); setSecret(""); toast.success("Keys removed"); load(); }
    catch (e: any) { toast.error(e.message); } finally { setBusy(""); }
  }

  return (
    <div className="max-w-3xl space-y-4">
      <div className="rounded-2xl border bg-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-semibold">
            <Wallet className="h-4 w-4 text-primary" /> Razorpay Payment Gateway
          </div>
          {status?.has_secret ? (
            <Badge className={status.mode === "live" ? "bg-emerald-600 hover:bg-emerald-600" : "bg-amber-500 hover:bg-amber-500"}>
              <CheckCircle2 className="mr-1 h-3 w-3" /> {status.mode === "live" ? "Live mode" : "Test mode"}
            </Badge>
          ) : (
            <Badge variant="outline" className="text-muted-foreground"><XCircle className="mr-1 h-3 w-3" /> Not configured</Badge>
          )}
        </div>

        <p className="text-sm text-muted-foreground">
          Get your keys from Razorpay Dashboard → Account &amp; Settings → API Keys. Batch and mentorship checkout use
          these keys immediately after saving.
        </p>

        <div className="space-y-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-muted-foreground">Key ID</label>
            <Input placeholder="rzp_live_XXXXXXXXXXXX" value={keyId} onChange={(e) => setKeyId(e.target.value.trim())} autoComplete="off" />
            {keyId && !mode && <p className="mt-1 text-xs text-destructive">Key ID should start with rzp_live_ or rzp_test_</p>}
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-muted-foreground">Key Secret</label>
            <Input
              type="password"
              autoComplete="new-password"
              placeholder={sameKey ? `Saved (${status?.secret_hint}) — leave blank to keep` : "Key Secret"}
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
            />
            <p className="mt-1 text-xs text-muted-foreground">
              <ShieldCheck className="mr-1 inline h-3 w-3" />The secret is stored on the server and never shown again.
            </p>
          </div>
          {mode === "test" && (
            <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-700">
              Test keys: students can't pay real money. Switch to live keys before launch.
            </p>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          <Button disabled={!!busy || !mode || (!secret.trim() && !sameKey)} onClick={save}>
            {busy === "save" ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <KeyRound className="mr-1 h-4 w-4" />}
            Save &amp; verify keys
          </Button>
          <Button variant="secondary" disabled={!!busy || !status?.has_secret} onClick={test}>
            {busy === "test" ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-1 h-4 w-4" />}
            Test connection
          </Button>
          {status?.has_secret && (
            <Button variant="ghost" className="text-destructive" disabled={!!busy} onClick={clear}>Remove keys</Button>
          )}
        </div>
        {status?.updated_at && <p className="text-xs text-muted-foreground">Last saved {new Date(status.updated_at).toLocaleString("en-IN")}</p>}
      </div>

      <div className="rounded-2xl border bg-card p-5 space-y-3">
        <div className="font-semibold">Webhook (recommended)</div>
        <p className="text-sm text-muted-foreground">
          Unlocks access even when a student pays in a UPI app and never comes back to the site. In Razorpay Dashboard →
          Account &amp; Settings → Webhooks → Add New Webhook, paste this URL and tick <b>payment.captured</b>,{" "}
          <b>payment.authorized</b> and <b>order.paid</b>. Leave the secret blank. Test and live mode each need their own webhook.
        </p>
        <div className="flex gap-2">
          <Input readOnly value={webhookUrl} className="font-mono text-xs" />
          <Button variant="secondary" onClick={() => { navigator.clipboard.writeText(webhookUrl); toast.success("Copied"); }}>
            <Copy className="h-4 w-4" />
          </Button>
        </div>
      </div>

      <div className="rounded-2xl border bg-card p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div className="font-semibold">Recent payments</div>
          <Button size="sm" variant="ghost" onClick={load}><RefreshCw className="h-4 w-4" /></Button>
        </div>
        {payments === null ? (
          <div className="text-sm text-muted-foreground"><Loader2 className="mr-1 inline h-4 w-4 animate-spin" />Loading…</div>
        ) : payments.length === 0 ? (
          <div className="text-sm text-muted-foreground">No checkouts yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-muted-foreground">
                <tr><th className="py-1 pr-3">When</th><th className="pr-3">Student</th><th className="pr-3">Item</th><th className="pr-3">Amount</th><th className="pr-3">Status</th><th>Payment ID</th></tr>
              </thead>
              <tbody>
                {payments.map((p) => (
                  <tr key={p.id} className="border-t">
                    <td className="py-1.5 pr-3 whitespace-nowrap">{new Date(p.created_at).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "short" })}</td>
                    <td className="pr-3">{p.email ?? "—"}</td>
                    <td className="pr-3">{p.item_title ?? p.kind}</td>
                    <td className="pr-3 whitespace-nowrap">₹{(Number(p.amount_paise) / 100).toLocaleString("en-IN")}</td>
                    <td className="pr-3">
                      <Badge variant={p.status === "paid" ? "default" : "outline"} className={p.status === "paid" ? "bg-emerald-600 hover:bg-emerald-600" : ""}>{p.status}</Badge>
                    </td>
                    <td className="font-mono text-xs">{p.rzp_payment_id ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
