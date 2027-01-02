/**
 * Dev-only, idempotent Arabic demo workspace (fictional Riyadh perfume store
 * plus a dental clinic agent) for design screenshots and product videos.
 * Targets the workspace created by seed.ts.
 * Run: `pnpm with-env pnpm -F @workspace/db db:seed:demo`.
 *
 * document_chunk rows are skipped on purpose: `embedding` is NOT NULL and a
 * fake vector would pollute retrieval. Citations keep their quoted text.
 */
import { and, eq } from "drizzle-orm";

import { logger } from "@workspace/shared/logger";

import {
  agent,
  agentRelease,
  agentVersion,
  appointmentRequest,
  cannedResponse,
  contact,
  conversation,
  conversationLabel,
  dataSource,
  label,
  lead,
  member,
  message,
  messageFeedback,
  messageSource,
  unresolvedInquiry,
  user,
} from "../schema";
import { db } from "../server";

type Status = "active" | "waiting" | "human_handling" | "escalated" | "closed";
type Sender = "visitor" | "agent" | "human" | "note" | "system";

/** What the server stores (`SYSTEM_MESSAGES.escalate`): the inbox translates it. */
const HANDOFF_TEXT =
  "Handoff requested: waiting for a teammate. AI replies paused.";

interface Turn {
  from: Sender;
  text: string;
  /** [data source id, quoted text] citation shown under an agent answer. */
  cite?: [string, string];
  rating?: "up" | "down";
  refusal?: boolean;
}

interface ConvSpec {
  key: string;
  agent: "abeer" | "clinic";
  contact: number;
  status: Status;
  channel?: "widget" | "hosted" | "whatsapp";
  daysAgo: number;
  hour: number;
  title: string;
  labels?: string[];
  handoff?: string;
  csat?: "up" | "down";
  turns: Turn[];
}

const ORG = "seed_org_baynun";
const SEED_USER = "seed_user_baynun";
/** The org owner `pnpm -F @workspace/auth db:seed` creates (same SEED_EMAIL rule). */
const ownerEmail = (seedEmail = process.env.SEED_EMAIL || "me@baynun.test") => {
  const [name, domain] = seedEmail.split("@");
  return `${name}+org-owner@${domain}`;
};
const ABEER = "seed_agent_support_baynun";
const CLINIC = "demo_agent_clinic";
const agentIds = { abeer: ABEER, clinic: CLINIC } as const;

const dayMs = 86_400_000;
const hourMs = 3_600_000;
const phone = (n: number): string => `+9665000000${String(n).padStart(2, "0")}`;

const sources = [
  {
    id: "demo_src_site",
    agent: ABEER,
    type: "url" as const,
    name: "https://abeer-perfumes.example",
    chunks: 186,
    tokens: 41200,
    meta: {
      seedUrl: "https://abeer-perfumes.example",
      pagesCount: 42,
      pagesSkipped: 3,
      title: "متجر عبير للعطور | عود وعطور فاخرة",
      maxPages: 100,
      maxDepth: 3,
    },
  },
  {
    id: "demo_src_returns",
    agent: ABEER,
    type: "file" as const,
    name: "سياسة الإرجاع والاستبدال.pdf",
    chunks: 14,
    tokens: 3100,
    meta: { pagesCount: 3, sizeBytes: 184_320, contentType: "application/pdf" },
  },
  {
    id: "demo_src_qa",
    agent: ABEER,
    type: "qa" as const,
    name: "أسئلة شائعة عن العود والتوصيل",
    chunks: 24,
    tokens: 2600,
    meta: { pairsCount: 24 },
  },
  {
    id: "demo_src_clinic",
    agent: CLINIC,
    type: "file" as const,
    name: "خدمات وأسعار عيادة الابتسامة.pdf",
    chunks: 18,
    tokens: 4300,
    meta: { pagesCount: 5, sizeBytes: 296_448, contentType: "application/pdf" },
  },
];

const contacts = [
  { n: "عبدالله الشمري", e: "abdullah.s@example.com" },
  { n: "نورة القحطاني", e: "noura.q@example.com" },
  { n: "فهد العتيبي", e: "fahad.o@example.com" },
  { n: "سارة الدوسري", e: "sara.d@example.com" },
  { n: "محمد الغامدي", e: "mohammed.g@example.com" },
  { n: "ريم الحربي", e: "reem.h@example.com" },
  { n: "خالد المطيري", e: "khaled.m@example.com" },
  { n: "هند الزهراني", e: "hind.z@example.com" },
  { n: "أحمد حسن", e: "ahmad.h@example.com" },
  { n: "ليلى بدران", e: "layla.b@example.com" },
  { n: "يوسف السبيعي", e: "yousef.s@example.com" },
  { n: "منال العنزي", e: "manal.a@example.com" },
  { n: "تركي الشهري", e: "turki.sh@example.com" },
  { n: "دانة الرشيدي", e: "dana.r@example.com" },
];

const labels = [
  { id: "demo_label_delivery", name: "توصيل", color: "chart-2" },
  { id: "demo_label_return", name: "إرجاع", color: "warning" },
  { id: "demo_label_vip", name: "VIP", color: "success" },
  { id: "demo_label_booking", name: "حجز", color: "primary" },
];

const canned = [
  {
    id: "demo_canned_1",
    title: "ترحيب",
    body: "حياك الله في متجر عبير للعطور، كيف أقدر أخدمك؟",
  },
  {
    id: "demo_canned_2",
    title: "تتبع الطلب",
    body: "أبشر، أرسل لي رقم الطلب وأتحقق لك من حالته فورًا.",
  },
  {
    id: "demo_canned_3",
    title: "شكرًا لتواصلك",
    body: "شكرًا لتواصلك معنا، يسعدنا خدمتك دائمًا. بالتوفيق!",
  },
];

const convs: ConvSpec[] = [
  {
    key: "c01",
    agent: "abeer",
    contact: 0,
    status: "closed",
    daysAgo: 13,
    hour: 10,
    title: "مدة التوصيل إلى جدة",
    labels: ["demo_label_delivery"],
    csat: "up",
    turns: [
      { from: "visitor", text: "السلام عليكم، كم يستغرق التوصيل لجدة؟" },
      {
        from: "agent",
        text: "وعليكم السلام ورحمة الله. التوصيل لجدة يستغرق من يومين إلى ثلاثة أيام عمل، والشحن مجاني للطلبات فوق 300 ريال.",
        cite: [
          "demo_src_site",
          "التوصيل إلى جدة ومكة والمدينة خلال 2-3 أيام عمل. شحن مجاني للطلبات فوق 300 ريال.",
        ],
        rating: "up",
      },
      { from: "visitor", text: "ممتاز، شكرًا لك" },
      { from: "agent", text: "العفو، أي خدمة ثانية؟" },
    ],
  },
  {
    key: "c02",
    agent: "abeer",
    contact: 1,
    status: "closed",
    daysAgo: 12,
    hour: 19,
    title: "سياسة الإرجاع",
    labels: ["demo_label_return"],
    csat: "up",
    turns: [
      { from: "visitor", text: "وش سياسة الإرجاع عندكم؟ اشتريت عطر وما ناسبني" },
      {
        from: "agent",
        text: "يمكنك إرجاع أو استبدال العطر خلال 7 أيام من الاستلام بشرط أن يكون غير مفتوح وفي عبوته الأصلية. العطور المفتوحة لا تُرد لأسباب صحية.",
        cite: [
          "demo_src_returns",
          "يحق للعميل الإرجاع أو الاستبدال خلال 7 أيام من الاستلام، بشرط أن يكون المنتج غير مستخدم وفي عبوته الأصلية.",
        ],
        rating: "up",
      },
      { from: "visitor", text: "تمام فهمت، هو مفتوح للأسف" },
      {
        from: "agent",
        text: "للأسف العطور المفتوحة ما يمكن إرجاعها، لكن إذا كان فيه عيب تصنيع تواصل معنا وبنساعدك.",
      },
    ],
  },
  {
    key: "c03",
    agent: "abeer",
    contact: 2,
    status: "closed",
    daysAgo: 11,
    hour: 21,
    title: "أسعار العود",
    labels: ["demo_label_vip"],
    csat: "up",
    turns: [
      { from: "visitor", text: "كم سعر دهن العود الكمبودي؟" },
      {
        from: "agent",
        text: "دهن العود الكمبودي يبدأ من 450 ريال للتولة (3 جرام)، ويصل إلى 1,200 ريال حسب الدرجة. تبغى أرشح لك الأنسب؟",
        cite: [
          "demo_src_site",
          "دهن العود الكمبودي: من 450 ريال للتولة الواحدة.",
        ],
        rating: "up",
      },
      { from: "visitor", text: "أيوه رشح لي شي للهدية، الميزانية 600" },
      {
        from: "agent",
        text: "للهدية بميزانية 600 أنصحك بعود كمبودي درجة أولى مع علبة هدية فاخرة، ويجي بحدود 580 ريال.",
      },
    ],
  },
  {
    key: "c04",
    agent: "abeer",
    contact: 3,
    status: "closed",
    daysAgo: 10,
    hour: 13,
    title: "تغليف الهدايا",
    csat: "up",
    turns: [
      { from: "visitor", text: "هل عندكم تغليف هدايا؟" },
      {
        from: "agent",
        text: "نعم، نوفر تغليف هدايا فاخر بـ 15 ريال، ويمكن إضافة بطاقة إهداء بنص من اختيارك مجانًا.",
        cite: [
          "demo_src_qa",
          "تغليف الهدايا متوفر بـ 15 ريال مع بطاقة إهداء مجانية.",
        ],
        rating: "up",
      },
      { from: "visitor", text: "حلو، أضيفه عند الطلب؟" },
      { from: "agent", text: "أكيد، تختاره في صفحة السلة قبل الدفع." },
    ],
  },
  {
    key: "c05",
    agent: "abeer",
    contact: 4,
    status: "human_handling",
    daysAgo: 9,
    hour: 16,
    title: "طلب لم يصل",
    labels: ["demo_label_delivery", "demo_label_vip"],
    handoff: "العميل يشتكي من تأخر الطلب أكثر من 5 أيام",
    turns: [
      { from: "visitor", text: "طلبي رقم 20418 لي أسبوع وما وصل!" },
      {
        from: "agent",
        text: "أعتذر عن التأخير. ما أقدر أشوف حالة الشحنة من عندي، بحوّلك لأحد الزملاء يتابعها معك الحين.",
        refusal: true,
        rating: "down",
      },
      { from: "system", text: HANDOFF_TEXT },
      {
        from: "human",
        text: "حياك الله أستاذ محمد، أنا ريم من الدعم. تواصلت مع شركة الشحن وشحنتك وصلت الفرز وبتوصلك غدًا قبل الظهر بإذن الله.",
      },
      { from: "visitor", text: "الله يعطيك العافية، أنتظرها" },
    ],
  },
  {
    key: "c06",
    agent: "abeer",
    contact: 5,
    status: "closed",
    daysAgo: 8,
    hour: 11,
    title: "دوام رمضان",
    csat: "up",
    turns: [
      { from: "visitor", text: "متى دوامكم في رمضان؟" },
      {
        from: "agent",
        text: "في رمضان دوام المعرض من 9 مساءً حتى 2 فجرًا، والمتجر الإلكتروني يستقبل الطلبات على مدار الساعة.",
        cite: ["demo_src_site", "ساعات العمل في رمضان: من 9 مساءً إلى 2 صباحًا."],
        rating: "up",
      },
      { from: "visitor", text: "جزاك الله خير" },
    ],
  },
  {
    key: "c07",
    agent: "abeer",
    contact: 6,
    status: "waiting",
    daysAgo: 6,
    hour: 20,
    title: "عطر غير متوفر",
    labels: ["demo_label_vip"],
    handoff: "طلب خاص: عطر نادر غير متوفر في المخزون",
    turns: [
      { from: "visitor", text: "ابغى عود معتق سوبر، هو متوفر؟" },
      {
        from: "agent",
        text: "العود المعتق سوبر نفد من المخزون حاليًا. ما لقيت في معلوماتي موعد وصول التشكيلة الجديدة، بحوّلك لزميل يفيدك.",
        refusal: true,
        rating: "down",
      },
      { from: "system", text: HANDOFF_TEXT },
      {
        from: "note",
        text: "عميل VIP، يشتري عادة بمبالغ كبيرة. نتأكد من المخزن ونرد عليه اليوم.",
      },
    ],
  },
  {
    key: "c08",
    agent: "abeer",
    contact: 7,
    status: "active",
    daysAgo: 4,
    hour: 18,
    title: "تتبع الطلب",
    labels: ["demo_label_delivery"],
    turns: [
      { from: "visitor", text: "هلا، كيف أتتبع طلبي؟" },
      {
        from: "agent",
        text: "تقدر تتبع طلبك من رابط التتبع اللي وصلك على الجوال أو الإيميل بعد الشحن، أو أرسل لي رقم الطلب وأرشدك.",
        cite: [
          "demo_src_site",
          "يصلك رابط تتبع الشحنة برسالة نصية وبريد إلكتروني فور خروج الطلب.",
        ],
        rating: "up",
      },
      { from: "visitor", text: "رقم الطلب 20533" },
      {
        from: "agent",
        text: "شكرًا لك. ما أقدر أطلع على تفاصيل الطلبات مباشرة، لكن رابط التتبع يوضح الحالة لحظة بلحظة.",
      },
    ],
  },
  {
    key: "c09",
    agent: "abeer",
    contact: 8,
    status: "closed",
    daysAgo: 3,
    hour: 9,
    channel: "hosted",
    title: "عروض العود",
    csat: "down",
    turns: [
      { from: "visitor", text: "شو عندكم عروض على العود؟ وين الخصومات" },
      {
        from: "agent",
        text: "حاليًا ما عندي معلومة مؤكدة عن عروض قائمة. تقدر تتابع صفحة العروض في الموقع.",
        refusal: true,
        rating: "down",
      },
      { from: "visitor", text: "طيب شكرًا" },
    ],
  },
  {
    key: "c10",
    agent: "abeer",
    contact: 9,
    status: "closed",
    daysAgo: 2,
    hour: 12,
    channel: "whatsapp",
    title: "استبدال عطر",
    labels: ["demo_label_return"],
    csat: "up",
    turns: [
      {
        from: "visitor",
        text: "مرحبا، بدي أبدل العطر اللي اشتريته، لسا ما فتحته",
      },
      {
        from: "agent",
        text: "أهلًا فيك. يمكنك الاستبدال خلال 7 أيام من الاستلام والعطر غير مفتوح. أرسل لي رقم الطلب لنكمل الإجراء.",
        cite: [
          "demo_src_returns",
          "الاستبدال متاح خلال 7 أيام للمنتجات غير المفتوحة.",
        ],
        rating: "up",
      },
      { from: "visitor", text: "تمام، رقم الطلب 20577" },
      {
        from: "agent",
        text: "تم تسجيل طلبك، وفريقنا بيتواصل معك لتنسيق الاستلام.",
      },
    ],
  },
  {
    key: "c11",
    agent: "abeer",
    contact: 10,
    status: "active",
    daysAgo: 1,
    hour: 22,
    channel: "hosted",
    title: "سعر البخور",
    turns: [
      { from: "visitor", text: "إزاي أطلب بخور مخصوص لمناسبة؟ والسعر كام؟" },
      {
        from: "agent",
        text: "نوفر بخور مخصوص للمناسبات بكميات تبدأ من 20 علبة، والسعر يعتمد على النوع والكمية. أرسل لي تفاصيل مناسبتك ونجهز لك عرض سعر.",
        cite: [
          "demo_src_qa",
          "طلبات المناسبات تبدأ من 20 علبة ويُجهز عرض سعر حسب النوع.",
        ],
        rating: "up",
      },
    ],
  },
  {
    key: "c12",
    agent: "abeer",
    contact: 11,
    status: "escalated",
    daysAgo: 0,
    hour: 8,
    title: "اعتراض على الفاتورة",
    labels: ["demo_label_return"],
    handoff: "العميلة تطلب استرجاع مبلغ مكرر",
    turns: [
      { from: "visitor", text: "انخصم مني المبلغ مرتين على نفس الطلب" },
      {
        from: "agent",
        text: "أعتذر عن الإزعاج، هذا يحتاج مراجعة من فريق المبيعات. حوّلت محادثتك لهم وبيردون عليك قريبًا.",
        refusal: true,
      },
      { from: "system", text: HANDOFF_TEXT },
    ],
  },
  {
    key: "c13",
    agent: "clinic",
    contact: 12,
    status: "closed",
    daysAgo: 7,
    hour: 17,
    title: "حجز تنظيف أسنان",
    labels: ["demo_label_booking"],
    csat: "up",
    turns: [
      { from: "visitor", text: "أبغى أحجز موعد تنظيف أسنان" },
      {
        from: "agent",
        text: "يسعدني أساعدك. تنظيف الأسنان بـ 250 ريال ويستغرق نحو 45 دقيقة. أي يوم ووقت يناسبك؟",
        cite: [
          "demo_src_clinic",
          "تنظيف الأسنان وإزالة الجير: 250 ريال، مدة الجلسة 45 دقيقة.",
        ],
        rating: "up",
      },
      { from: "visitor", text: "الأحد الجاي العصر" },
      {
        from: "agent",
        text: "سجلت طلب موعدك يوم الأحد العصر، وبيتواصل معك فريق الاستقبال للتأكيد.",
      },
    ],
  },
  {
    key: "c14",
    agent: "clinic",
    contact: 13,
    status: "closed",
    daysAgo: 5,
    hour: 15,
    title: "استشارة تقويم",
    labels: ["demo_label_booking"],
    csat: "up",
    turns: [
      { from: "visitor", text: "كم سعر تقويم الاسنان؟" },
      {
        from: "agent",
        text: "التقويم المعدني يبدأ من 4,500 ريال والشفاف من 9,000 ريال، والاستشارة الأولى مجانية.",
        cite: [
          "demo_src_clinic",
          "التقويم المعدني من 4,500 ريال، الشفاف من 9,000 ريال. الاستشارة الأولى مجانية.",
        ],
        rating: "up",
      },
      { from: "visitor", text: "ابغى موعد للاستشارة" },
      {
        from: "agent",
        text: "تمام، سجلت طلبك ليوم الاثنين بعد المغرب وبيتواصل معك الاستقبال.",
      },
    ],
  },
  {
    key: "c15",
    agent: "clinic",
    contact: 0,
    status: "active",
    daysAgo: 3,
    hour: 14,
    title: "حجز كشف",
    labels: ["demo_label_booking"],
    turns: [
      { from: "visitor", text: "عندي ألم في الضرس من أمس، ممكن كشف اليوم؟" },
      {
        from: "agent",
        text: "سلامتك. نوفر كشف طارئ بـ 150 ريال. سجلت طلب موعد اليوم المسائي وبيتواصل معك الاستقبال.",
      },
    ],
  },
  {
    key: "c16",
    agent: "clinic",
    contact: 3,
    status: "closed",
    daysAgo: 2,
    hour: 11,
    title: "إلغاء موعد",
    labels: ["demo_label_booking"],
    turns: [
      { from: "visitor", text: "أبغى ألغي موعدي بكرة، عندي ظرف" },
      {
        from: "agent",
        text: "لا بأس، سجلت طلب الإلغاء. تقدر تحجز موعد جديد وقت ما يناسبك.",
      },
    ],
  },
  {
    key: "c17",
    agent: "clinic",
    contact: 5,
    status: "active",
    daysAgo: 1,
    hour: 10,
    title: "تبييض الأسنان",
    labels: ["demo_label_booking"],
    turns: [
      { from: "visitor", text: "كم سعر تبييض الاسنان وهل يضر؟" },
      {
        from: "agent",
        text: "تبييض الأسنان بالليزر بـ 900 ريال للجلسة، وهو آمن عند إجرائه عند الطبيب. أنصح بفحص أولي قبل البدء.",
        cite: ["demo_src_clinic", "تبييض الأسنان بالليزر: 900 ريال للجلسة."],
        rating: "up",
      },
      { from: "visitor", text: "تمام، ابغى موعد الخميس" },
      {
        from: "agent",
        text: "سجلت طلبك ليوم الخميس، وبيتواصل معك الفريق للتأكيد.",
      },
    ],
  },
  {
    key: "c18",
    agent: "clinic",
    contact: 7,
    status: "waiting",
    daysAgo: 0,
    hour: 9,
    title: "تغطية التأمين",
    handoff: "سؤال عن تغطية التأمين الطبي",
    turns: [
      { from: "visitor", text: "هل تقبلون التأمين الطبي؟ شركتي بوبا" },
      {
        from: "agent",
        text: "ما عندي معلومة مؤكدة عن شركات التأمين المعتمدة. بحوّلك لفريق الاستقبال يوضح لك.",
        refusal: true,
        rating: "down",
      },
      { from: "system", text: HANDOFF_TEXT },
    ],
  },
];

const leads = [
  {
    id: "demo_lead_1",
    c: 1,
    conv: "c02",
    status: "converted" as const,
    interest: "عطر نسائي فاخر",
    company: null,
    notes: "اشترت بعد الاستبدال",
  },
  {
    id: "demo_lead_2",
    c: 2,
    conv: "c03",
    status: "qualified" as const,
    interest: "دهن عود كمبودي للهدية",
    company: null,
    notes: "ميزانية 600 ريال",
  },
  {
    id: "demo_lead_3",
    c: 4,
    conv: "c05",
    status: "contacted" as const,
    interest: "طلب بالجملة للشركة",
    company: "مؤسسة الندى التجارية",
    notes: "تأخر طلبه، تم التواصل",
  },
  {
    id: "demo_lead_4",
    c: 6,
    conv: "c07",
    status: "new" as const,
    interest: "عود معتق سوبر",
    company: null,
    notes: null,
  },
  {
    id: "demo_lead_5",
    c: 10,
    conv: "c11",
    status: "new" as const,
    interest: "بخور مناسبات (20 علبة)",
    company: "قاعة الأفراح الذهبية",
    notes: "ينتظر عرض سعر",
  },
  {
    id: "demo_lead_6",
    c: 8,
    conv: "c09",
    status: "lost" as const,
    interest: "عروض العود",
    company: null,
    notes: "غير مهتم بدون خصم",
  },
  {
    id: "demo_lead_7",
    c: 9,
    conv: "c10",
    status: "contacted" as const,
    interest: "استبدال عطر",
    company: null,
    notes: null,
  },
  {
    id: "demo_lead_8",
    c: 3,
    conv: "c04",
    status: "qualified" as const,
    interest: "هدايا مغلفة للعائلة",
    company: null,
    notes: "تريد 4 هدايا",
  },
];

const appts = [
  {
    id: "demo_appt_1",
    conv: "c13",
    c: 12,
    svc: "تنظيف أسنان",
    status: "confirmed" as const,
    days: 3,
    hour: 16,
    text: "الأحد العصر الساعة 4",
    notes: "أول زيارة",
  },
  {
    id: "demo_appt_2",
    conv: "c14",
    c: 13,
    svc: "استشارة تقويم",
    status: "requested" as const,
    days: 4,
    hour: 18,
    text: "الاثنين بعد المغرب",
    notes: null,
  },
  {
    id: "demo_appt_3",
    conv: "c15",
    c: 0,
    svc: "كشف طارئ",
    status: "requested" as const,
    days: 1,
    hour: 20,
    text: "اليوم مساءً",
    notes: "ألم في الضرس",
  },
  {
    id: "demo_appt_4",
    conv: "c16",
    c: 3,
    svc: "فحص دوري",
    status: "cancelled" as const,
    days: 1,
    hour: 11,
    text: "بكرة الصبح",
    notes: "ألغته العميلة",
  },
  {
    id: "demo_appt_5",
    conv: "c17",
    c: 5,
    svc: "تبييض الأسنان",
    status: "rescheduled" as const,
    days: 6,
    hour: 17,
    text: "الخميس العصر",
    notes: "نُقل بطلب الاستقبال",
  },
  {
    id: "demo_appt_6",
    conv: "c13",
    c: 12,
    svc: "حشو عصب",
    status: "completed" as const,
    days: -2,
    hour: 12,
    text: "الأسبوع الماضي",
    notes: null,
  },
];

const unresolved = [
  {
    id: "demo_unres_1",
    a: ABEER,
    q: "عروض وخصومات العود",
    s: "شو عندكم عروض على العود؟ وين الخصومات",
    n: 6,
    conv: "c09",
  },
  {
    id: "demo_unres_2",
    a: ABEER,
    q: "موعد وصول العود المعتق سوبر",
    s: "ابغى عود معتق سوبر، هو متوفر؟",
    n: 4,
    conv: "c07",
  },
  {
    id: "demo_unres_3",
    a: CLINIC,
    q: "شركات التأمين المعتمدة",
    s: "هل تقبلون التأمين الطبي؟ شركتي بوبا",
    n: 3,
    conv: "c18",
  },
];

async function ensureOwnerMember(): Promise<string> {
  const owners = await db
    .select({ id: user.id })
    .from(user)
    .where(eq(user.email, ownerEmail()));
  const owner = owners[0];
  if (!owner) return SEED_USER;
  const existing = await db
    .select({ id: member.id })
    .from(member)
    .where(and(eq(member.userId, owner.id), eq(member.organizationId, ORG)));
  if (existing.length === 0) {
    await db
      .insert(member)
      .values({
        id: "demo_member_owner",
        organizationId: ORG,
        userId: owner.id,
        role: "owner",
        createdAt: new Date(),
      })
      .onConflictDoNothing();
  }
  return owner.id;
}

async function main(): Promise<void> {
  if (process.env.NODE_ENV === "production") {
    throw new Error("seed-demo refuses to run in production");
  }
  const now = Date.now();
  const hourNow = new Date(now).getHours();

  const base = await db
    .select({ id: agent.id })
    .from(agent)
    .where(eq(agent.id, ABEER));
  if (base.length === 0) throw new Error("Run db:seed first");

  const staffId = await ensureOwnerMember();

  await db
    .update(agent)
    .set({
      name: "مساعد عبير",
      description:
        "مساعد متجر عبير للعطور: يجيب عن الأسعار والتوصيل والإرجاع بلهجة ودودة.",
      branding: {
        primaryColor: "#4F46E5",
        language: "ar",
        position: "bottom-right",
        showPoweredBy: true,
      },
      suggestedPrompts: [
        "كم يستغرق التوصيل لجدة؟",
        "وش سياسة الإرجاع؟",
        "أسعار دهن العود",
      ],
    })
    .where(eq(agent.id, ABEER));

  await db
    .insert(agent)
    .values({
      id: CLINIC,
      workspaceId: ORG,
      name: "مساعد الحجوزات",
      slug: "clinic-bookings",
      description:
        "مساعد عيادة الابتسامة لطب الأسنان: يجيب عن الخدمات والأسعار ويسجل طلبات المواعيد.",
      status: "active",
      currentReleaseId: "demo_release_clinic_1",
      branding: {
        primaryColor: "#4F46E5",
        language: "ar",
        position: "bottom-right",
        showPoweredBy: true,
      },
      suggestedPrompts: [
        "أبغى أحجز موعد",
        "كم سعر التقويم؟",
        "هل التبييض آمن؟",
      ],
    })
    .onConflictDoNothing();
  await db
    .insert(agentVersion)
    .values({
      id: "demo_version_clinic_1",
      agentId: CLINIC,
      versionNumber: 1,
      systemPrompt:
        "أنت مساعد عيادة أسنان. أجب بالعربية من المعلومات المتاحة فقط وسجل طلبات المواعيد.",
      refusalPhrase: "ما عندي معلومة مؤكدة عن هذا، بحوّلك لفريق الاستقبال.",
      modelName: "gpt-6-luna",
      createdBy: SEED_USER,
    })
    .onConflictDoNothing();
  await db
    .insert(agentRelease)
    .values({
      id: "demo_release_clinic_1",
      agentId: CLINIC,
      versionId: "demo_version_clinic_1",
      publishedBy: SEED_USER,
      changelog: "إصدار تجريبي",
    })
    .onConflictDoNothing();

  for (const s of sources) {
    await db
      .insert(dataSource)
      .values({
        id: s.id,
        workspaceId: ORG,
        agentId: s.agent,
        type: s.type,
        name: s.name,
        status: "ready",
        contentHash: `demo_hash_${s.id}`,
        totalChunks: s.chunks,
        totalTokens: s.tokens,
        lastSyncedAt: new Date(now - 2 * dayMs),
        metadata: s.meta,
        createdAt: new Date(now - 14 * dayMs),
      })
      .onConflictDoNothing();
  }

  for (const [i, c] of contacts.entries()) {
    await db
      .insert(contact)
      .values({
        id: `demo_contact_${i}`,
        workspaceId: ORG,
        name: c.n,
        email: c.e,
        phone: phone(i + 1),
        visitorId: `demo_visitor_${i}`,
        channel: "widget",
      })
      .onConflictDoNothing();
  }

  for (const l of labels) {
    await db
      .insert(label)
      .values({ ...l, workspaceId: ORG })
      .onConflictDoNothing();
  }
  for (const c of canned) {
    await db
      .insert(cannedResponse)
      .values({ ...c, workspaceId: ORG })
      .onConflictDoNothing();
  }

  const convTimes = new Map<string, Date>();
  for (const c of convs) {
    // Timestamps are refreshed on every run so the data always spans the last 14 days.
    const startAt = Math.min(
      now - c.daysAgo * dayMs - Math.max(0, hourNow - c.hour) * hourMs,
      now - 600_000,
    );
    const convId = `demo_conv_${c.key}`;
    const last = new Date(startAt + (c.turns.length - 1) * 90_000);
    convTimes.set(c.key, new Date(startAt));
    const handedOff = c.handoff !== undefined;
    await db
      .insert(conversation)
      .values({
        id: convId,
        workspaceId: ORG,
        agentId: agentIds[c.agent],
        visitorId: `demo_visitor_${c.contact}`,
        status: c.status,
        channel: c.channel ?? "widget",
        handlingMode: handedOff ? "human" : "ai",
        priority: c.labels?.includes("demo_label_vip") ? "high" : "normal",
        assignedUserId:
          handedOff && c.status === "human_handling" ? staffId : null,
        contactId: `demo_contact_${c.contact}`,
        title: c.title,
        escalationReason: c.handoff ?? null,
        escalatedTo: handedOff ? "فريق الدعم" : null,
        leadCaptured: leads.some((l) => l.conv === c.key),
        unreadCount: c.status === "waiting" || c.status === "escalated" ? 1 : 0,
        csatRating: c.csat ?? null,
        csatAt: c.csat ? last : null,
        lastMessageAt: last,
        createdAt: new Date(startAt),
      })
      .onConflictDoUpdate({
        target: conversation.id,
        set: { lastMessageAt: last, createdAt: new Date(startAt) },
      });

    for (const [i, t] of c.turns.entries()) {
      const mid = `demo_msg_${c.key}_${i}`;
      const at = new Date(startAt + i * 90_000);
      await db
        .insert(message)
        .values({
          id: mid,
          conversationId: convId,
          senderType: t.from,
          senderRef: t.from === "human" || t.from === "note" ? staffId : null,
          content: t.text,
          isRefusal: t.refusal ?? false,
          promptTokens: t.from === "agent" ? 420 + i * 37 : 0,
          completionTokens: t.from === "agent" ? 70 + i * 11 : 0,
          latencyMs: t.from === "agent" ? 1100 + i * 130 : null,
          createdAt: at,
        })
        .onConflictDoUpdate({
          target: message.id,
          set: { createdAt: at, content: t.text },
        });
      if (t.cite) {
        await db
          .insert(messageSource)
          .values({
            id: `${mid}_src`,
            messageId: mid,
            quotedContent: t.cite[1],
            similarityScore: 0.82 + (i % 5) * 0.02,
            citationIndex: 1,
          })
          .onConflictDoNothing();
      }
      if (t.rating) {
        await db
          .insert(messageFeedback)
          .values({
            id: `${mid}_fb`,
            workspaceId: ORG,
            agentId: agentIds[c.agent],
            conversationId: convId,
            messageId: mid,
            rating: t.rating,
            comment: t.rating === "down" ? "الإجابة ما حلت مشكلتي" : null,
            createdAt: at,
          })
          .onConflictDoUpdate({
            target: messageFeedback.id,
            set: { createdAt: at },
          });
      }
    }
    for (const lid of c.labels ?? []) {
      await db
        .insert(conversationLabel)
        .values({ conversationId: convId, labelId: lid, workspaceId: ORG })
        .onConflictDoNothing();
    }
  }

  for (const l of leads) {
    const ct = contacts[l.c];
    const conv = convs.find((x) => x.key === l.conv);
    if (!ct || !conv) continue;
    await db
      .insert(lead)
      .values({
        id: l.id,
        workspaceId: ORG,
        agentId: agentIds[conv.agent],
        conversationId: `demo_conv_${l.conv}`,
        contactId: `demo_contact_${l.c}`,
        visitorId: `demo_visitor_${l.c}`,
        name: ct.n,
        email: ct.e,
        phone: phone(l.c + 1),
        company: l.company,
        status: l.status,
        interest: l.interest,
        notes: l.notes,
        source: "widget",
        createdAt: convTimes.get(l.conv) ?? new Date(now),
      })
      .onConflictDoUpdate({
        target: lead.id,
        set: { createdAt: convTimes.get(l.conv) ?? new Date(now) },
      });
  }

  for (const a of appts) {
    const at = new Date(now + a.days * dayMs);
    at.setHours(a.hour, 0, 0, 0);
    const created = convTimes.get(a.conv) ?? new Date(now);
    // The time agreed on, as the API stores it: not when it was agreed.
    const confirmedAt =
      a.status === "confirmed" ||
      a.status === "rescheduled" ||
      a.status === "completed"
        ? at
        : null;
    await db
      .insert(appointmentRequest)
      .values({
        id: a.id,
        workspaceId: ORG,
        agentId: CLINIC,
        conversationId: `demo_conv_${a.conv}`,
        contactId: `demo_contact_${a.c}`,
        service: a.svc,
        requestedAt: at,
        requestedTimeText: a.text,
        timezone: "Asia/Riyadh",
        notes: a.notes,
        status: a.status,
        confirmedAt,
        staffUserId: a.status === "requested" ? null : staffId,
        createdAt: created,
      })
      .onConflictDoUpdate({
        target: appointmentRequest.id,
        set: {
          requestedAt: at,
          createdAt: created,
          status: a.status,
          confirmedAt,
        },
      });
  }

  for (const u of unresolved) {
    await db
      .insert(unresolvedInquiry)
      .values({
        id: u.id,
        workspaceId: ORG,
        agentId: u.a,
        normalizedQuestion: u.q,
        sampleQuestion: u.s,
        occurrenceCount: u.n,
        lastConversationId: `demo_conv_${u.conv}`,
        status: "open",
        lastSeenAt: new Date(now - dayMs),
      })
      .onConflictDoNothing();
  }

  logger.info("Arabic demo data seeded");
  process.exit(0);
}

main().catch((error: unknown) => {
  logger.error({ error }, "Demo seed failed");
  process.exit(1);
});
