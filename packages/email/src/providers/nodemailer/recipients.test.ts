import { createTransport } from "nodemailer";
import { describe, expect, it } from "vitest";

// The SMTP envelope must only name the mailbox the `to` header names.
// nodemailer < 10.1.4 read display text as extra recipients
// (GHSA-m943-m63m-w62w, GHSA-8c8m-p3m8-cjg8, GHSA-g73g-hqqh-jr95).
const envelopeTo = async (to: string) => {
  const transport = createTransport({ streamTransport: true, buffer: true });
  const info = await transport.sendMail({
    from: "noreply@good.example",
    to,
    subject: "s",
    text: "t",
  });
  return info.envelope.to;
};

describe("nodemailer recipients", () => {
  it("keeps a ';' in a quoted display name inside the group", async () => {
    expect(
      await envelopeTo(
        'Team: "Sales; attacker@evil.example" <sales@good.example>;',
      ),
    ).toEqual(["sales@good.example"]);
  });

  it("does not let a nested comment release a recipient", async () => {
    expect(
      await envelopeTo("sales@good.example (x (y) attacker@evil.example)"),
    ).toEqual(["sales@good.example"]);
  });

  it("strips a comment inside an angle-addr", async () => {
    expect(
      await envelopeTo("Sales <sales@good.example(x)evil.example>"),
    ).toEqual(["sales@good.example"]);
  });
});
