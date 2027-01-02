/**
 * Competitor comparisons (#123). Every claim about a competitor carries the
 * public page it came from and the date we read it; nothing here is a claim
 * we could not link to. Baynun's own column repeats only what the landing page
 * already says. Re-read the sources and update `retrievedAt` before changing a
 * value.
 */

export interface LocalizedText {
  readonly ar: string;
  readonly en: string;
}

export interface FactSource {
  /** Public page the claim was read from. */
  readonly url: string;
  /** ISO date (YYYY-MM-DD) the page was read. */
  readonly retrievedAt: string;
}

export interface SourcedFact {
  readonly value: LocalizedText;
  readonly source: FactSource;
}

export interface ComparisonRow {
  readonly id: string;
  readonly label: LocalizedText;
  readonly baynun: LocalizedText;
  readonly competitor: SourcedFact;
}

export interface ComparisonFaqItem {
  readonly id: string;
  readonly question: LocalizedText;
  readonly answer: LocalizedText;
}

export interface Comparison {
  readonly slug: string;
  readonly competitor: { readonly name: string; readonly url: string };
  readonly compare: {
    readonly title: LocalizedText;
    readonly description: LocalizedText;
  };
  readonly alternatives: {
    readonly title: LocalizedText;
    readonly description: LocalizedText;
  };
  readonly rows: readonly ComparisonRow[];
  readonly migration: readonly LocalizedText[];
  readonly faq: readonly ComparisonFaqItem[];
}

const CHATBASE_PRICING: FactSource = {
  url: "https://www.chatbase.co/pricing",
  retrievedAt: "2026-12-13",
};

const CHATBASE_FAQ: FactSource = {
  url: "https://www.chatbase.co/docs/faq/faq",
  retrievedAt: "2026-12-05",
};

const chatbase: Comparison = {
  slug: "chatbase",
  competitor: { name: "Chatbase", url: "https://www.chatbase.co" },
  compare: {
    title: {
      ar: "بَيْنُون مقابل Chatbase: بديل Chatbase عربي من الأساس",
      en: "Baynun vs Chatbase: an Arabic-first Chatbase alternative",
    },
    description: {
      ar: "مقارنة بالمصادر بين بَيْنُون وChatbase في الأسعار واللغات وواتساب وصندوق الوارد ومكان البيانات، مع رابط وتاريخ لكل معلومة.",
      en: "A sourced comparison of Baynun and Chatbase on pricing, languages, WhatsApp, team inbox and data location, with a link and date for every fact.",
    },
  },
  alternatives: {
    title: {
      ar: "بديل Chatbase لخدمة العملاء بالعربية",
      en: "Chatbase alternative for Arabic customer service",
    },
    description: {
      ar: "تبحث عن بديل Chatbase؟ اطّلع على خطوات إعداد وكيلك في بَيْنُون، ثم قارن الحقائق بمصادرها.",
      en: "Looking for a Chatbase alternative? See the steps to set up your agent in Baynun, then compare the sourced facts.",
    },
  },
  rows: [
    {
      id: "pricing",
      label: { ar: "الأسعار", en: "Pricing" },
      baynun: {
        ar: "البدء مجاني ضمن حدود الخطة المجانية وبدون بطاقة. الخطط المدفوعة بـ149 و449 ريالًا سعوديًا في الشهر، ولا تشمل ضريبة القيمة المضافة 15%.",
        en: "Free to start within the free plan's limits, no card needed. Paid plans are SAR\u00a0149 and SAR\u00a0449 a month, before 15% VAT.",
      },
      competitor: {
        value: {
          ar: "عند الدفع الشهري: خطة Hobby بـ40 دولارًا أمريكيًا في الشهر، وخطة Basic بـ150، وخطة Business بـ500. وعند الدفع السنوي: 32 و120 و400 دولارًا في الشهر (خصم 20%). خطة Enterprise بسعر مخصص، وتجربة لمدة 7 أيام.",
          en: "Billed monthly: Hobby US$40/month, Basic US$150/month, Business US$500/month. Billed yearly: US$32, US$120 and US$400/month (20% off). Enterprise is custom. 7-day trial.",
        },
        source: CHATBASE_PRICING,
      },
    },
    {
      id: "languages",
      label: { ar: "اللغات", en: "Languages" },
      baynun: {
        ar: "العربية والإنجليزية. لوحة التحكم وويدجت الموقع من اليمين إلى اليسار.",
        en: "Arabic and English. In Arabic, the dashboard and the chat widget run right to left.",
      },
      competitor: {
        value: {
          ar: "أكثر من 95 لغة منها العربية، مع اكتشاف تلقائي للغة العميل.",
          en: "95+ languages including Arabic, with automatic language detection.",
        },
        source: CHATBASE_FAQ,
      },
    },
    {
      id: "whatsapp",
      label: { ar: "واتساب", en: "WhatsApp" },
      baynun: {
        ar: "ليس بعد. لم نطلق واتساب، والوكيل يعمل اليوم على موقعك.",
        en: "Not yet. WhatsApp hasn't launched; today the agent runs on your website.",
      },
      competitor: {
        value: {
          ar: "تكامل واتساب مدرج في كل الخطط المعروضة في جدول مقارنة الخطط.",
          en: "WhatsApp integration listed as included on every plan in the plan comparison table.",
        },
        source: CHATBASE_PRICING,
      },
    },
    {
      id: "inbox",
      label: { ar: "صندوق وارد للفريق", en: "Team inbox" },
      baynun: {
        ar: "صندوق وارد مشترك. تولَّ المحادثة لتتوقف الردود الآلية، ثم أعدها للوكيل متى شئت.",
        en: "A shared inbox. Take over a conversation to pause automatic replies, then hand it back to the agent.",
      },
      competitor: {
        value: {
          ar: "صندوق وارد مشترك وتذاكر (Chatbase Helpdesk) في خطة Basic وما فوقها.",
          en: "Shared inbox and ticketing (Chatbase Helpdesk) on the Basic plan and above.",
        },
        source: CHATBASE_PRICING,
      },
    },
    {
      id: "data",
      label: { ar: "مكان البيانات", en: "Data location" },
      baynun: {
        ar: "في أيرلندا لدى Vercel وSupabase، وليس في السعودية.",
        en: "In Ireland with Vercel and Supabase, not in Saudi Arabia.",
      },
      competitor: {
        value: {
          ar: "تذكر صفحة الأسئلة الشائعة أن البيانات مخزّنة على خوادم AWS ومشفّرة أثناء النقل والتخزين، ولم نجد منطقة الاستضافة في تلك الصفحة.",
          en: "Its FAQ says data is stored on AWS servers, encrypted in transit and at rest. We didn't find a hosting region on that page.",
        },
        source: CHATBASE_FAQ,
      },
    },
  ],
  migration: [
    {
      ar: "اجمع روابط الصفحات والملفات التي درّبت عليها وكيلك في Chatbase.",
      en: "List the website pages and files your Chatbase agent was trained on.",
    },
    {
      ar: "أنشئ وكيلًا في بَيْنُون من رابط موقعك، وأضف ملفات PDF.",
      en: "Create a Baynun agent from your website link and add your PDF files.",
    },
    {
      ar: "جرّبه بأسئلة عملائك الحقيقية وبلهجاتهم، وراجع المصادر خلف إجاباته قبل النشر.",
      en: "Preview it with your customers' real questions, in their dialects, and check the sources behind its answers before you publish.",
    },
    {
      ar: "انشر الوكيل، وأضف نطاق موقعك إلى قائمته المسموحة، ثم ضع وسم السكربت مكان أداة Chatbase.",
      en: "Publish the agent, add your site's domain to its allowed list, then put its script tag where the Chatbase widget was.",
    },
    {
      ar: "إن كنت تستخدم واتساب، أبقِه على أداتك الحالية حتى نطلقه في بَيْنُون.",
      en: "If you use WhatsApp, keep it on your current tool until Baynun launches it.",
    },
  ],
  faq: [
    {
      id: "alternative",
      question: {
        ar: "هل بَيْنُون بديل Chatbase؟",
        en: "Is Baynun a Chatbase alternative?",
      },
      answer: {
        ar: "بَيْنُون وكيل ذكي لخدمة العملاء على موقعك، عربي من الأساس، يرد من محتواك ويستطيع فريقك تولّي المحادثة. إن كنت تحتاج واتساب اليوم، فبَيْنُون لا يدعمه بعد.",
        en: "Baynun is an Arabic-first AI customer service agent for your website. It answers from your content, and your team can take over a conversation. If you need WhatsApp today, Baynun doesn't support it yet.",
      },
    },
    {
      id: "sources",
      question: {
        ar: "من أين جاءت معلومات Chatbase؟",
        en: "Where do the Chatbase facts come from?",
      },
      answer: {
        ar: "من صفحات Chatbase العامة. بجانب كل معلومة رابط مصدرها وتاريخ قراءتنا له. الأسعار والميزات تتغير، فراجع موقعهم قبل أن تقرر.",
        en: "From Chatbase's public pages. Each fact links to its source with the date we read it. Prices and features change, so check their site before you decide.",
      },
    },
    {
      id: "move",
      question: {
        ar: "هل أحتاج إلى نقل بياناتي من Chatbase؟",
        en: "Do I need to export anything from Chatbase?",
      },
      answer: {
        ar: "لا يلزم تصدير شيء للبدء. يتعلّم بَيْنُون من رابط موقعك وملفات PDF، فتبدأ من المصادر نفسها التي درّبت عليها وكيلك. ولا تنتقل سجلات المحادثات والإعدادات من Chatbase.",
        en: "No export is needed to start. Baynun learns from your website link and PDF files, so you start from the same sources you trained your agent on. Your Chatbase conversation history and settings don't move over.",
      },
    },
    {
      id: "price",
      question: { ar: "كم سعر بَيْنُون؟", en: "How much does Baynun cost?" },
      answer: {
        ar: "البدء مجاني ضمن حدود الخطة المجانية وبدون بطاقة. الخطط المدفوعة بـ149 و449 ريالًا سعوديًا في الشهر، ولا تشمل ضريبة القيمة المضافة 15%. لتفعيل خطة مدفوعة، تواصل معنا.",
        en: "Free to start within the free plan's limits, no card needed. Paid plans are SAR\u00a0149 and SAR\u00a0449 a month, before 15% VAT. Contact us to activate a paid plan.",
      },
    },
  ],
};

export const comparisons: readonly Comparison[] = [chatbase];

export const getComparison = (slug: string) =>
  comparisons.find((comparison) => comparison.slug === slug) ?? null;

/** Picks the text for a locale; Arabic is the fallback. */
export const localize = (text: LocalizedText, locale: string) =>
  locale === "en" ? text.en : text.ar;
