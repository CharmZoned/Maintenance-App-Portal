export function providerWebhookStoreResponse(error: { message: string } | null): {
  status: number;
  body: Record<string, unknown>;
} {
  if (!error) return { status: 200, body: { ok: true } };
  if (/does not exist|schema cache/i.test(error.message)) {
    return { status: 503, body: { error: "recorder_unavailable" } };
  }
  return { status: 500, body: { error: error.message } };
}
