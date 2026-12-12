/**
 * A keyword stand-in for the analysis model in the offline outcome eval
 * (issue #607): reads the transcript the real prompt carries and answers
 * the structured output from Arabic and English cue words. No network, no
 * paid provider. It is deliberately crude: the offline score measures the
 * extraction plumbing and the database-signal rules around a model, not the
 * live model's judgement (`eval:outcome` measures that).
 */
import { fakeAnalysisModel } from "./fake-analysis-model";

const cues = (words: string[]) =>
  new RegExp(
    words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"),
    "iu",
  );

const THANKS = cues([
  "thank",
  "thanks",
  "thx",
  "cheers",
  "great",
  "perfect",
  "awesome",
  "شكرا",
  "مشكور",
  "يعطيك العافية",
  "جزاك الله",
  "تسلم",
  "ممتاز",
]);
const UNHAPPY = cues([
  "unacceptable",
  "didn't help",
  "disappointing",
  "annoying",
  "still nothing",
  "still dropping",
  "that's you",
  "ما يصير",
  "ما استفدت",
  "خسارة",
  "مزعج",
  "ولا وصلني",
  "اللي هو أنتم",
  "للحين يفصل",
]);
const BOOKED = cues([
  "appointment request",
  "reservation request",
  "requested",
  "request is sent",
  "i booked",
  "طلبت لك",
  "طلب موعد",
  "طلب حجز",
  "تم إرسال طلب",
  "حجزت",
]);
const LEAD = cues([
  "will call you",
  "will contact you",
  "will email you",
  "reach out",
  "send a proposal",
  "send you a quote",
  "receive a quote",
  "passed your number",
  "بيتواصل",
  "بيتصلون",
  "بيرسل",
  "بيوصلك العرض",
  "يوصلك ايميل",
]);
const ESCALATED = cues([
  "teammate will reply",
  "passing this to",
  "passed your request",
  "connect you with",
  "أحد أعضاء فريقنا",
  "بحوّل",
  "حولت طلبك",
  "بوصلك بفريق",
]);
const UNANSWERED = cues([
  "don't have information",
  "don't have that information",
  "couldn't find",
  "can't find",
  "not able to answer",
  "please contact",
  "please call",
  "please email",
  "لا تتوفر لدي",
  "لم أجد",
  "ما لقيت",
  "ما أقدر أجاوب",
  "تواصل مع",
  "اتصل على",
  "راسل",
]);

interface Line {
  role: string;
  text: string;
}

function transcriptOf(prompt: string): Line[] {
  const body = prompt.split("Conversation:\n")[1] ?? "";
  return body.split("\n").flatMap((raw) => {
    const at = raw.indexOf(": ");
    return at > 0 ? [{ role: raw.slice(0, at), text: raw.slice(at + 2) }] : [];
  });
}

function judge(prompt: string) {
  const lines = transcriptOf(prompt);
  const all = lines.map((line) => line.text).join("\n");
  const last = lines.at(-1);
  const customer = lines
    .filter((line) => line.role === "customer")
    .map((line) => line.text)
    .join("\n");
  const unhappy = UNHAPPY.test(customer);
  const outcome = lines.some((line) => line.role === "staff")
    ? "escalated"
    : ESCALATED.test(all)
      ? "escalated"
      : BOOKED.test(all)
        ? "booked"
        : LEAD.test(all)
          ? "lead"
          : UNANSWERED.test(all) || unhappy
            ? "unresolved"
            : last?.role === "assistant" && /[?؟]\s*$/u.test(last.text)
              ? "ongoing"
              : "resolved";
  return {
    sentiment: unhappy
      ? "negative"
      : THANKS.test(customer)
        ? "positive"
        : "neutral",
    intent: "question",
    topic: "general",
    needsFollowUp: outcome === "unresolved",
    outcome,
  };
}

export function fakeOutcomeModel() {
  return fakeAnalysisModel(judge);
}
