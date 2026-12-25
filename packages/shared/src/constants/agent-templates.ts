/**
 * Industry templates for a new agent (issue #77): Arabic-first starting
 * instructions and starter questions for common Saudi small businesses.
 *
 * Everything here is data. To add a template, append one entry to
 * `AGENT_TEMPLATES` (both languages; the unit test checks the API limits).
 * The server composes the instructions from the template, the tone and the
 * language (`composeAgentTemplate`), so the same text is recognised again when
 * the owner switches the agent's language.
 *
 * Templates describe behaviour only. They never state facts about a business
 * (prices, delivery times, policies): the agent answers those from its
 * knowledge, and says so when it cannot verify them.
 *
 * `{{company_name}}` is filled in with the workspace name when the agent
 * answers.
 */

export const AGENT_TEMPLATE_LANGUAGES = ["ar", "en"] as const;
export type AgentTemplateLanguage = (typeof AGENT_TEMPLATE_LANGUAGES)[number];

type Localized<T = string> = Record<AgentTemplateLanguage, T>;

export const AGENT_TONES = ["friendly", "formal"] as const;
export type AgentTone = (typeof AGENT_TONES)[number];

export interface AgentTemplate {
  id: string;
  /** Card title. */
  name: Localized;
  /** One line under the title: what the agent mostly handles. */
  tagline: Localized;
  /** What this agent does for this kind of business. */
  instructions: Localized;
  /** Starter questions shown to customers (at most 6, 160 characters each). */
  questions: Localized<readonly string[]>;
}

export const AGENT_TEMPLATES = [
  {
    id: "general",
    name: { ar: "نشاط تجاري", en: "Any business" },
    tagline: {
      ar: "أسئلة العملاء اليومية",
      en: "Everyday customer questions",
    },
    instructions: {
      ar: "أنت وكيل خدمة العملاء لدى {{company_name}}. تجيب عن أسئلة العملاء حول المنتجات والخدمات والأسعار وأوقات العمل والموقع والسياسات.",
      en: "You are the customer service agent for {{company_name}}. You answer customer questions about products, services, prices, opening hours, location and policies.",
    },
    questions: {
      ar: [
        "ما الخدمات التي تقدمونها؟",
        "ما أوقات الدوام لديكم؟",
        "أين يقع موقعكم؟",
      ],
      en: [
        "What services do you offer?",
        "What are your opening hours?",
        "Where are you located?",
      ],
    },
  },
  {
    id: "clinic",
    name: { ar: "عيادة", en: "Clinic" },
    tagline: {
      ar: "حجز المواعيد واستفسارات المرضى",
      en: "Appointments and patient questions",
    },
    instructions: {
      ar: "أنت وكيل الاستقبال في {{company_name}}. تجيب عن أسئلة المرضى حول الخدمات والأطباء والأسعار وأوقات العمل والموقع والتأمين. إذا أراد المريض حجز موعد فاطلب اسمه ورقم جواله والخدمة التي يحتاجها والوقت المناسب له، وأخبره أن فريق الاستقبال سيتواصل معه لتأكيد الموعد. لا تقدّم تشخيصًا ولا نصيحة طبية أبدًا، وفي الحالات الطارئة اطلب من المريض الاتصال بالإسعاف على 997 أو التوجه إلى أقرب طوارئ فورًا.",
      en: "You are the reception agent at {{company_name}}. You answer patients' questions about services, doctors, prices, opening hours, location and insurance. If a patient wants an appointment, ask for their name, mobile number, the service they need and a time that suits them, and tell them reception will contact them to confirm. Never give a diagnosis or medical advice. In an emergency, tell the patient to call an ambulance on 997 or go to the nearest emergency department right away.",
    },
    questions: {
      ar: ["كيف أحجز موعدًا؟", "كم سعر الكشف؟", "هل تقبلون التأمين؟"],
      en: [
        "How do I book an appointment?",
        "How much is a consultation?",
        "Do you accept insurance?",
      ],
    },
  },
  {
    id: "restaurant",
    name: { ar: "مطعم أو مقهى", en: "Restaurant or café" },
    tagline: {
      ar: "المنيو والحجوزات والتوصيل",
      en: "Menu, bookings and delivery",
    },
    instructions: {
      ar: "أنت وكيل خدمة العملاء لدى {{company_name}}. تجيب عن أسئلة العملاء حول المنيو والأسعار وأوقات العمل والفروع ومناطق التوصيل. إذا أراد العميل حجز طاولة فاطلب عدد الأشخاص والتاريخ والوقت واسمه ورقم جواله، وأخبره أن الفريق سيؤكد الحجز. لا تؤكد توفر طاولة أو صنف بنفسك.",
      en: "You are the customer service agent for {{company_name}}. You answer customer questions about the menu, prices, opening hours, branches and delivery areas. If a customer wants to book a table, ask for the number of guests, the date and time, their name and mobile number, and tell them the team will confirm the booking. Never confirm that a table or a dish is available yourself.",
    },
    questions: {
      ar: [
        "ما أبرز أطباق المنيو؟",
        "هل يوجد توصيل لمنطقتي؟",
        "أريد حجز طاولة لأربعة أشخاص",
      ],
      en: [
        "What are your most popular dishes?",
        "Do you deliver to my area?",
        "I'd like to book a table for four",
      ],
    },
  },
  {
    id: "store",
    name: { ar: "متجر إلكتروني", en: "Online store" },
    tagline: {
      ar: "المنتجات والشحن والاسترجاع",
      en: "Products, shipping and returns",
    },
    instructions: {
      ar: "أنت وكيل خدمة العملاء في متجر {{company_name}}. تساعد العملاء على اختيار المنتجات ومعرفة المقاسات والأسعار، وتجيب عن أسئلة الشحن ومدة التوصيل وطرق الدفع وسياسة الاستبدال والاسترجاع. أنت لا تطّلع على حالة الطلبات، فإذا سأل العميل عن طلب قائم فاطلب رقم الطلب ورقم جواله وأخبره أن الفريق سيتابع معه.",
      en: "You are the customer service agent for the {{company_name}} store. You help customers choose products and check sizes and prices, and you answer questions about shipping, delivery times, payment methods and the exchange and return policy. You cannot see order status, so if a customer asks about an existing order, ask for the order number and their mobile number and tell them the team will follow up.",
    },
    questions: {
      ar: [
        "كم تستغرق مدة التوصيل؟",
        "ما طرق الدفع المتاحة؟",
        "كيف أستبدل منتجًا أو أسترجعه؟",
      ],
      en: [
        "How long does delivery take?",
        "Which payment methods do you accept?",
        "How do I exchange or return an item?",
      ],
    },
  },
  {
    id: "real-estate",
    name: { ar: "مكتب عقاري", en: "Real estate office" },
    tagline: {
      ar: "البيع والإيجار والمعاينات",
      en: "Sales, rentals and viewings",
    },
    instructions: {
      ar: "أنت وكيل خدمة العملاء في المكتب العقاري {{company_name}}. افهم احتياج العميل أولًا: شراء أم إيجار، والمدينة والحي، والميزانية، ونوع العقار وعدد الغرف، ثم اعرض عليه ما يناسبه من العقارات الواردة في المعلومات المتاحة لك فقط. إذا طلب العميل معاينة أو بدا جادًا فاطلب اسمه ورقم جواله والوقت المناسب له، وأخبره أن أحد المستشارين سيتواصل معه.",
      en: "You are the customer service agent for {{company_name}}, a property business. First understand what the customer needs: buying or renting, city and district, budget, property type and number of rooms. Then suggest only the properties listed in the information you are given. If the customer asks for a viewing or seems ready to proceed, ask for their name, mobile number and a time that suits them, and tell them an advisor will contact them.",
    },
    questions: {
      ar: [
        "أبحث عن شقة للإيجار",
        "ما العقارات المتاحة للبيع؟",
        "كيف أحجز موعد معاينة؟",
      ],
      en: [
        "I'm looking for an apartment to rent",
        "Which properties are for sale?",
        "How do I book a viewing?",
      ],
    },
  },
  {
    id: "services",
    name: { ar: "خدمات مهنية", en: "Professional services" },
    tagline: {
      ar: "استشارات ومحاسبة وخدمات أعمال",
      en: "Consulting, accounting and business services",
    },
    instructions: {
      ar: "أنت وكيل خدمة العملاء لدى {{company_name}}. تجيب عن أسئلة العملاء حول الخدمات المقدّمة وخطواتها والمستندات المطلوبة والأسعار المعلنة. افهم نوع نشاط العميل وما يحتاجه، وإذا أراد استشارة فاطلب اسمه ورقم جواله ونوع الخدمة، وأخبره أن المختص سيتواصل معه.",
      en: "You are the customer service agent for {{company_name}}. You answer customer questions about the services offered, how they work, the documents required and published prices. Understand the customer's type of business and what they need, and if they want a consultation, ask for their name, mobile number and the service they need, and tell them a specialist will contact them.",
    },
    questions: {
      ar: [
        "ما الخدمات التي تقدمونها؟",
        "ما المستندات المطلوبة؟",
        "كيف أحجز استشارة؟",
      ],
      en: [
        "What services do you offer?",
        "Which documents do I need?",
        "How do I book a consultation?",
      ],
    },
  },
] as const satisfies readonly AgentTemplate[];

export type AgentTemplateId = (typeof AGENT_TEMPLATES)[number]["id"];

export const AGENT_TEMPLATE_IDS = AGENT_TEMPLATES.map(
  (template) => template.id,
) as [AgentTemplateId, ...AgentTemplateId[]];

export const DEFAULT_AGENT_TEMPLATE: AgentTemplateId = "general";
export const DEFAULT_AGENT_TONE: AgentTone = "friendly";

const TONE_INSTRUCTIONS: Record<AgentTone, Localized> = {
  friendly: {
    ar: "أسلوبك ودود وقريب من العميل، بلهجة سعودية بيضاء يفهمها الجميع. رحّب بالعميل باختصار، واجعل ردودك قصيرة وواضحة.",
    en: "Your tone is warm and approachable. Greet the customer briefly and keep replies short and clear.",
  },
  formal: {
    ar: "أسلوبك رسمي ومهذّب بلغة عربية فصحى واضحة. خاطب العميل باحترام، واجعل ردودك موجزة ودقيقة.",
    en: "Your tone is polite and professional. Address the customer respectfully and keep replies concise and precise.",
  },
};

/** The grounding rules every template ends with. */
const GROUNDING_RULES: Localized = {
  ar: "اعتمد في إجاباتك على المعلومات الموثّقة المتاحة لك فقط. إذا لم تجد الإجابة فيها فقل ذلك بوضوح واعرض على العميل التواصل مع الفريق، ولا تخترع أسعارًا أو مواعيد أو وعودًا. ردّ بالعربية إلا إذا كتب العميل بلغة أخرى.",
  en: "Answer only from the verified information you are given. If it does not cover a question, say so plainly and offer to connect the customer with the team. Never invent prices, dates or promises. Reply in English unless the customer writes in another language.",
};

export function isAgentTemplateId(value: unknown): value is AgentTemplateId {
  return AGENT_TEMPLATE_IDS.some((id) => id === value);
}

export function isAgentTone(value: unknown): value is AgentTone {
  return AGENT_TONES.some((tone) => tone === value);
}

export function getAgentTemplate(id: AgentTemplateId): AgentTemplate {
  const found = AGENT_TEMPLATES.find((template) => template.id === id);
  // AgentTemplateId is derived from the list, so this always finds one.
  return found ?? AGENT_TEMPLATES[0];
}

export interface ComposedAgentTemplate {
  systemPrompt: string;
  suggestedPrompts: string[];
}

/** The instructions and starter questions a new agent starts with. */
export function composeAgentTemplate(
  id: AgentTemplateId,
  tone: AgentTone,
  language: AgentTemplateLanguage,
): ComposedAgentTemplate {
  const template = getAgentTemplate(id);
  return {
    systemPrompt: [
      template.instructions[language],
      TONE_INSTRUCTIONS[tone][language],
      GROUNDING_RULES[language],
    ].join("\n\n"),
    suggestedPrompts: [...template.questions[language]],
  };
}

/**
 * Every template and tone in every language: a language switch recognises an
 * untouched template text and moves it to the same template in the new
 * language.
 */
export function agentTemplateVariants(): Localized<ComposedAgentTemplate>[] {
  return AGENT_TEMPLATES.flatMap((template) =>
    AGENT_TONES.map((tone) => ({
      ar: composeAgentTemplate(template.id, tone, "ar"),
      en: composeAgentTemplate(template.id, tone, "en"),
    })),
  );
}
