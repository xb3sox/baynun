/**
 * Test-only stand-in for Moyasar's REST API, installed as `fetch`. It lives
 * in the test tree so it can never be selected by a deployment. Requests to
 * any other host pass through to the real fetch.
 */
const API = "https://api.moyasar.com/v1";

interface SimInvoice {
  id: string;
  status: string;
  amount: number;
  currency: string;
  url: string;
  metadata: Record<string, string> | null;
  expired_at: string | null;
  /** Extra (unverified) entries in the invoice's embedded payment list. */
  extraPayments?: { id: string; status: string }[];
}

interface SimPayment {
  id: string;
  status: string;
  amount: number;
  currency: string;
  refunded: number;
  invoice_id: string | null;
  metadata: Record<string, string> | null;
  created_at: string;
  updated_at: string;
  refunded_at: string | null;
  voided_at: string | null;
  source: { type: string; number: string; token: string };
}

export interface SimRequest {
  method: string;
  path: string;
  authorization: string | null;
  body: Record<string, unknown> | null;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

export const createMoyasarSimulator = (realFetch: typeof fetch) => {
  const invoices = new Map<string, SimInvoice>();
  const payments = new Map<string, SimPayment>();
  const requests: SimRequest[] = [];
  /** Injected provider failures: the next `times` matching requests fail. */
  const failures: { prefix: string; status: number; times: number }[] = [];
  let gate: {
    path: string;
    skip: number;
    reached: () => void;
    release: Promise<void>;
  } | null = null;

  const fetchImpl = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    if (!url.startsWith(API)) return realFetch(input, init);

    const path = url.slice(API.length);
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const body =
      typeof init?.body === "string"
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : null;
    requests.push({
      method,
      path,
      authorization: headers.get("authorization"),
      body,
    });
    const failure = failures.find(
      (f) => f.times > 0 && path.startsWith(f.prefix),
    );
    if (failure) {
      failure.times -= 1;
      return json(failure.status, { type: "api_error" });
    }
    // Serialize the response first, so a paused read returns the state at
    // read time (like a slow network reply), not the state at release.
    const response = respond(method, path, body);
    if (gate && method === "GET" && path === gate.path && gate.skip-- <= 0) {
      const current = gate;
      gate = null;
      current.reached();
      await current.release;
    }
    return response;
  };

  const respond = (
    method: string,
    path: string,
    body: Record<string, unknown> | null,
  ): Response => {
    if (method === "POST" && path === "/invoices" && body) {
      const id = crypto.randomUUID();
      const invoice: SimInvoice = {
        id,
        status: "initiated",
        amount: body.amount as number,
        currency: body.currency as string,
        url: `https://checkout.moyasar.com/invoices/${id}`,
        metadata: (body.metadata as Record<string, string>) ?? null,
        expired_at: (body.expired_at as string) ?? null,
      };
      invoices.set(id, invoice);
      return json(201, invoice);
    }
    const invoiceMatch = /^\/invoices\/([^/]+)$/.exec(path);
    if (method === "GET" && invoiceMatch) {
      const invoice = invoices.get(decodeURIComponent(invoiceMatch[1]!));
      if (!invoice) return json(404, { type: "not_found" });
      // The show-invoice response lists the payment attempts made on it.
      const onInvoice = [...payments.values()]
        .filter((p) => p.invoice_id === invoice.id)
        .map(({ source: _source, ...p }) => p);
      const { extraPayments = [], ...shown } = invoice;
      return json(200, {
        ...shown,
        payments: [...onInvoice, ...extraPayments],
      });
    }
    const cancelMatch = /^\/invoices\/([^/]+)\/cancel$/.exec(path);
    if (method === "PUT" && cancelMatch) {
      const invoice = invoices.get(decodeURIComponent(cancelMatch[1]!));
      if (!invoice) return json(404, { type: "not_found" });
      if (invoice.status === "paid") return json(400, { type: "invalid" });
      invoice.status = "canceled";
      return json(200, invoice);
    }
    const paymentMatch = /^\/payments\/([^/]+)$/.exec(path);
    if (method === "GET" && paymentMatch) {
      const payment = payments.get(decodeURIComponent(paymentMatch[1]!));
      return payment ? json(200, payment) : json(404, { type: "not_found" });
    }
    return json(404, { type: "not_found" });
  };

  /** A payer attempt on a hosted invoice; overrides model tampering. */
  const pay = (
    invoiceId: string,
    overrides: Partial<Omit<SimPayment, "id">> = {},
  ) => {
    const invoice = invoices.get(invoiceId);
    if (!invoice) throw new Error(`unknown invoice ${invoiceId}`);
    const at = new Date().toISOString();
    const payment: SimPayment = {
      id: crypto.randomUUID(),
      status: "paid",
      amount: invoice.amount,
      currency: invoice.currency,
      refunded: 0,
      invoice_id: invoiceId,
      metadata: invoice.metadata,
      created_at: at,
      updated_at: at,
      refunded_at: null,
      voided_at: null,
      source: {
        type: "creditcard",
        number: "4111-XXXX-XXXX-1111",
        token: "token_sim",
      },
      ...overrides,
    };
    payments.set(payment.id, payment);
    if (payment.status === "paid") invoice.status = "paid";
    return payment;
  };

  const setPayment = (id: string, patch: Partial<SimPayment>) => {
    const payment = payments.get(id);
    if (!payment) throw new Error(`unknown payment ${id}`);
    Object.assign(payment, { updated_at: new Date().toISOString() }, patch);
  };

  /**
   * A dashboard refund, as Moyasar's refund endpoint describes it: the
   * cumulative `refunded` grows; `status` becomes `refunded` once it reaches
   * the amount (whether a partial refund keeps `paid` is not documented, so
   * `partialStatus` lets a test pick).
   */
  const refund = (id: string, amount: number, partialStatus = "paid") => {
    const payment = payments.get(id);
    if (!payment) throw new Error(`unknown payment ${id}`);
    const refunded = Math.min(payment.amount, payment.refunded + amount);
    const at = new Date().toISOString();
    Object.assign(payment, {
      refunded,
      refunded_at: at,
      updated_at: at,
      status: refunded >= payment.amount ? "refunded" : partialStatus,
    });
  };

  /** The next `times` requests whose path starts with `prefix` fail. */
  const failNext = (prefix: string, status: number, times = 1) => {
    failures.push({ prefix, status, times });
  };

  const setInvoice = (id: string, patch: Partial<SimInvoice>) => {
    const invoice = invoices.get(id);
    if (!invoice) throw new Error(`unknown invoice ${id}`);
    Object.assign(invoice, patch);
  };

  /** Holds a GET of `path` (after `skip` passes) until `release()`. */
  const pauseNext = (path: string, skip = 0) => {
    let reached!: () => void;
    let release!: () => void;
    const reachedPromise = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const releasePromise = new Promise<void>((resolve) => {
      release = resolve;
    });
    gate = { path, skip, reached, release: releasePromise };
    return { reached: reachedPromise, release };
  };

  return {
    fetch: fetchImpl as typeof fetch,
    pauseNext,
    requests,
    invoices,
    pay,
    refund,
    failNext,
    setPayment,
    setInvoice,
  };
};
