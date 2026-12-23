import QRCode from "react-qr-code";

import { formatRate, formatSar, riyadhDate, riyadhTime } from "./format";

import type { TaxInvoiceDetailResponse } from "@workspace/api/schema";
import type { TFunction } from "i18next";

type DocumentKey =
  | "title"
  | "formatNote"
  | "number"
  | "issueDate"
  | "issueTime"
  | "supplyDate"
  | "seller"
  | "buyer"
  | "vatNumber"
  | "crNumber"
  | "address"
  | "description"
  | "quantity"
  | "unitPrice"
  | "vatRate"
  | "vatAmount"
  | "lineTotal"
  | "subtotal"
  | "vatTotal"
  | "grandTotal"
  | "includesVat"
  | "currency"
  | "qr"
  | "qrPayload";

interface Labels {
  ar: TFunction<"billing">;
  en: TFunction<"billing">;
}

/**
 * Arabic label first (the invoice language), English under it. The English
 * line keeps the Arabic alignment; `bdi` keeps its own direction.
 */
const Label = ({
  k,
  labels,
  suffix,
}: {
  k: DocumentKey;
  labels: Labels;
  suffix?: React.ReactNode;
}) => (
  <>
    <span className="block">
      {labels.ar(`invoice.document.${k}`)}
      {suffix}
    </span>
    <span className="text-muted-foreground block text-xs print:text-black">
      <bdi lang="en" dir="ltr">
        {labels.en(`invoice.document.${k}`)}
      </bdi>
    </span>
  </>
);

/** Ids, numbers and dates: always LTR, isolated inside the Arabic text. */
const Ltr = ({ children }: { children: React.ReactNode }) => (
  <bdi dir="ltr" className="wrap-anywhere tabular-nums">
    {children}
  </bdi>
);

const Money = ({ halalas, labels }: { halalas: number; labels: Labels }) => (
  <Ltr>
    {formatSar(halalas)} {labels.en("invoice.document.currency")}
  </Ltr>
);

/**
 * Printable simplified tax invoice (ZATCA phase 1 format): Arabic primary,
 * right to left, bilingual labels. Black on white when printed whatever the
 * screen theme, since a printed tax document must stay legible.
 * The QR image is drawn on the server as SVG from the stored Base64 TLV.
 */
export const InvoiceDocument = ({
  detail: { invoice, lines },
  labels,
}: {
  detail: TaxInvoiceDetailResponse;
  labels: Labels;
}) => {
  const issueDate = riyadhDate(invoice.issuedAt);
  const supplyDate = riyadhDate(invoice.suppliedAt);
  const { seller } = invoice;
  const charges = (line: TaxInvoiceDetailResponse["lines"][number]) =>
    [
      { key: "quantity", value: <Ltr>{line.quantity}</Ltr> },
      {
        key: "unitPrice",
        value: <Money halalas={line.unitPrice} labels={labels} />,
      },
      {
        key: "vatRate",
        value: <Ltr>{formatRate(line.vatRateBasisPoints)}</Ltr>,
      },
      {
        key: "vatAmount",
        value: <Money halalas={line.vatAmount} labels={labels} />,
      },
      {
        key: "lineTotal",
        value: <Money halalas={line.lineTotal} labels={labels} />,
      },
    ] as const;

  return (
    <article
      dir="rtl"
      lang="ar"
      aria-labelledby="invoice-title"
      className="bg-background text-foreground mx-auto flex w-full max-w-3xl flex-col gap-6 rounded-lg border p-4 sm:p-8 print:max-w-none print:rounded-none print:border-0 print:bg-white print:p-0 print:text-black"
    >
      <header className="flex flex-col-reverse items-start justify-between gap-4 sm:flex-row print:break-inside-avoid print:flex-row">
        <div className="flex flex-col gap-1">
          <h1 id="invoice-title" className="text-2xl font-bold">
            {labels.ar("invoice.document.title")}
            <span className="text-muted-foreground block text-base font-medium print:text-black">
              <bdi lang="en" dir="ltr">
                {labels.en("invoice.document.title")}
              </bdi>
            </span>
          </h1>
          <p className="text-muted-foreground text-xs print:text-black">
            {labels.ar("invoice.document.formatNote")}
          </p>
        </div>
        <figure className="flex flex-col items-center gap-1">
          <div className="rounded-md bg-white p-2">
            <QRCode
              value={invoice.qrBase64}
              size={136}
              level="M"
              bgColor="#ffffff"
              fgColor="#000000"
              role="img"
              aria-label={`${labels.ar("invoice.document.qr")} / ${labels.en("invoice.document.qr")}`}
            />
          </div>
          <figcaption className="text-muted-foreground text-xs print:text-black">
            {labels.ar("invoice.document.qr")}
          </figcaption>
        </figure>
      </header>

      <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3 print:break-inside-avoid print:grid-cols-3">
        <div>
          <dt className="font-medium">
            <Label k="number" labels={labels} />
          </dt>
          <dd className="mt-1">
            <Ltr>{invoice.invoiceNumber}</Ltr>
          </dd>
        </div>
        <div>
          <dt className="font-medium">
            <Label k="issueDate" labels={labels} />
          </dt>
          <dd className="mt-1">
            <Ltr>{issueDate}</Ltr>
          </dd>
        </div>
        <div>
          <dt className="font-medium">
            <Label k="issueTime" labels={labels} />
          </dt>
          <dd className="mt-1">
            <Ltr>{riyadhTime(invoice.issuedAt)}</Ltr>
          </dd>
        </div>
        {supplyDate !== issueDate && (
          <div>
            <dt className="font-medium">
              <Label k="supplyDate" labels={labels} />
            </dt>
            <dd className="mt-1">
              <Ltr>{supplyDate}</Ltr>
            </dd>
          </div>
        )}
      </dl>

      <div className="grid grid-cols-1 gap-4 text-sm sm:grid-cols-2 print:break-inside-avoid print:grid-cols-2">
        <section
          aria-labelledby="invoice-seller"
          className="flex flex-col gap-1"
        >
          <h2 id="invoice-seller" className="font-semibold">
            <Label k="seller" labels={labels} />
          </h2>
          <p>{seller.legalNameAr}</p>
          {seller.legalNameEn && (
            <p>
              <bdi lang="en" dir="ltr">
                {seller.legalNameEn}
              </bdi>
            </p>
          )}
          <p>
            {labels.ar("invoice.document.vatNumber")}:{" "}
            <Ltr>{seller.vatNumber}</Ltr>
          </p>
          {seller.crNumber && (
            <p>
              {labels.ar("invoice.document.crNumber")}:{" "}
              <Ltr>{seller.crNumber}</Ltr>
            </p>
          )}
          <address className="not-italic">
            {seller.addressLines.map((line) => (
              <span key={line} className="block">
                {line}
              </span>
            ))}
          </address>
        </section>
        <section
          aria-labelledby="invoice-buyer"
          className="flex flex-col gap-1"
        >
          <h2 id="invoice-buyer" className="font-semibold">
            <Label k="buyer" labels={labels} />
          </h2>
          <p>
            <bdi>{invoice.buyerName}</bdi>
          </p>
          {invoice.buyerVatNumber && (
            <p>
              {labels.ar("invoice.document.vatNumber")}:{" "}
              <Ltr>{invoice.buyerVatNumber}</Ltr>
            </p>
          )}
          {invoice.buyerAddress && (
            <address className="not-italic">{invoice.buyerAddress}</address>
          )}
        </section>
      </div>

      {/* Keep each charge beside its label on phones. Print retains the full table. */}
      <ul className="divide-y rounded-lg border px-3 md:hidden print:hidden">
        {lines.map((line) => (
          <li key={line.id} className="py-4 text-sm wrap-anywhere">
            <p className="font-semibold" dir="auto">
              {line.descriptionAr}
            </p>
            {line.descriptionEn && (
              <p className="text-muted-foreground text-xs">
                <bdi lang="en" dir="ltr">
                  {line.descriptionEn}
                </bdi>
              </p>
            )}
            <dl className="mt-4 flex flex-col gap-3">
              {charges(line).map(({ key, value }) => (
                <div
                  key={key}
                  className="flex flex-wrap items-baseline justify-between gap-x-3 last:border-t last:pt-3 last:font-semibold"
                >
                  <dt>
                    <Label k={key} labels={labels} />
                  </dt>
                  <dd className="tabular-nums">{value}</dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
      <div
        className="hidden overflow-x-auto md:block print:block print:overflow-visible"
        role="region"
        aria-labelledby="invoice-title"
      >
        <table className="w-full min-w-[36rem] border-collapse text-sm print:min-w-0 print:text-xs">
          <thead>
            <tr className="border-b text-start align-bottom">
              <th scope="col" className="py-2 pe-2 text-start font-medium">
                <Label k="description" labels={labels} />
              </th>
              <th scope="col" className="px-2 py-2 text-end font-medium">
                <Label k="quantity" labels={labels} />
              </th>
              <th scope="col" className="px-2 py-2 text-end font-medium">
                <Label k="unitPrice" labels={labels} />
              </th>
              <th scope="col" className="px-2 py-2 text-end font-medium">
                <Label k="vatRate" labels={labels} />
              </th>
              <th scope="col" className="px-2 py-2 text-end font-medium">
                <Label k="vatAmount" labels={labels} />
              </th>
              <th scope="col" className="py-2 ps-2 text-end font-medium">
                <Label k="lineTotal" labels={labels} />
              </th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => (
              <tr
                key={line.id}
                className="border-b align-top print:break-inside-avoid"
              >
                <td className="py-2 pe-2 wrap-anywhere">
                  <span className="block">{line.descriptionAr}</span>
                  {line.descriptionEn && (
                    <span className="text-muted-foreground block text-xs print:text-black">
                      <bdi lang="en" dir="ltr">
                        {line.descriptionEn}
                      </bdi>
                    </span>
                  )}
                </td>
                {charges(line).map(({ key, value }) => (
                  <td key={key} className="px-2 py-2 text-end last:pe-0">
                    {value}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="ms-auto flex w-full max-w-sm flex-col gap-2 text-sm print:break-inside-avoid">
        <dl className="flex flex-col gap-2">
          <div className="flex items-start justify-between gap-4">
            <dt>
              <Label k="subtotal" labels={labels} />
            </dt>
            <dd>
              <Money halalas={invoice.subtotal} labels={labels} />
            </dd>
          </div>
          <div className="flex items-start justify-between gap-4">
            <dt>
              <Label k="vatTotal" labels={labels} />{" "}
              <Ltr>({formatRate(invoice.vatRateBasisPoints)})</Ltr>
            </dt>
            <dd>
              <Money halalas={invoice.vatAmount} labels={labels} />
            </dd>
          </div>
          <div className="flex items-start justify-between gap-4 border-t pt-2 text-base font-semibold">
            <dt>
              <Label k="grandTotal" labels={labels} />
            </dt>
            <dd>
              <Money halalas={invoice.total} labels={labels} />
            </dd>
          </div>
        </dl>
        <p className="text-muted-foreground text-xs print:text-black">
          {labels.ar("invoice.document.includesVat")} /{" "}
          <span lang="en" dir="ltr">
            {labels.en("invoice.document.includesVat")}
          </span>
        </p>
      </div>

      <section aria-labelledby="invoice-qr-payload" className="text-xs">
        <h2 id="invoice-qr-payload" className="font-medium">
          <Label k="qrPayload" labels={labels} />
        </h2>
        <p dir="ltr" className="mt-1 text-start font-mono break-all">
          {invoice.qrBase64}
        </p>
      </section>
    </article>
  );
};
