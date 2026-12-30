"use client";

import { useRef, useState } from "react";

import { useTranslation } from "@workspace/i18n";
import {
  AGENT_TEMPLATES,
  CURRENT_AGREEMENT,
} from "@workspace/shared/constants";
import { Button } from "@workspace/ui-web/button";
import { ChoiceChips } from "@workspace/ui-web/choice-chips";
import { Disclosure } from "@workspace/ui-web/disclosure";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@workspace/ui-web/field";
import { Icons } from "@workspace/ui-web/icons";
import { Input } from "@workspace/ui-web/input";
import { Spinner } from "@workspace/ui-web/spinner";

import { AgreementCheckbox } from "~/modules/agreement/agreement-checkbox";

import { LanguageField } from "../agents/components/language-field";
import { siteHost } from "../agents/create/site-host";
import { StepHeading } from "../agents/create/step-heading";
import { ToneField } from "../agents/create/tone-field";
import {
  BUSINESS_NAME_COUNT_FROM,
  BUSINESS_NAME_MAX,
  isBusinessName,
  nameFromHost,
} from "./business-name";
import { errorCode } from "./create-workspace";
import { AGREEMENT_CHANGED, SetupProblem } from "./setup-problem";

import type { AgentLanguage } from "../agents/lib/create-flow";
import type { SetupAnswers, SetupPhase } from "./create-everything";
import type { SetupDraft } from "./draft";
import type { AgentTemplateId } from "@workspace/shared/constants";

const TEMPLATE_ICONS: Record<AgentTemplateId, typeof Icons.Store> = {
  general: Icons.Store,
  clinic: Icons.Stethoscope,
  restaurant: Icons.UtensilsCrossed,
  store: Icons.ShoppingBag,
  "real-estate": Icons.Building2,
  services: Icons.Briefcase,
};

interface DetailsQuestionProps {
  readonly draft: SetupDraft;
  readonly headingRef: React.Ref<HTMLHeadingElement>;
  /** Also asks for the business name, and for the agreement if needed. */
  readonly isNewBusiness: boolean;
  readonly hasAcceptedAgreement: boolean;
  readonly pageLanguage: AgentLanguage;
  readonly phase: SetupPhase | null;
  readonly error: unknown;
  readonly plansHref?: string;
  readonly onChange: (changes: Partial<SetupDraft>) => void;
  readonly onChangeSite: () => void;
  readonly onSubmit: (answers: SetupAnswers) => void;
}

/** Everything is filled in already, except what only the person can say. */
export function DetailsQuestion({
  draft,
  headingRef,
  isNewBusiness,
  hasAcceptedAgreement,
  pageLanguage,
  phase,
  error,
  plansHref,
  onChange,
  onChangeSite,
  onSubmit,
}: DetailsQuestionProps) {
  const { t } = useTranslation("dashboard");
  const site = draft.site ?? null;
  const language = draft.language ?? pageLanguage;
  const businessName = draft.businessName ?? nameFromHost(site);
  const agentName =
    draft.agentName ??
    (isNewBusiness ? t("agents.create.start.namePlaceholder") : "");

  const [invalid, setInvalid] = useState<"business" | "agent" | null>(null);
  const [isAgentOpen, setIsAgentOpen] = useState(false);
  const businessRef = useRef<HTMLInputElement>(null);
  const agentRef = useRef<HTMLInputElement>(null);
  const isPending = phase !== null;
  const asksAgreement =
    isNewBusiness && !hasAcceptedAgreement && CURRENT_AGREEMENT !== null;
  const template =
    AGENT_TEMPLATES.find(({ id }) => id === draft.template) ??
    AGENT_TEMPLATES[0];

  const submit = (form: HTMLFormElement) => {
    if (isPending) return;
    if (isNewBusiness && !isBusinessName(businessName)) {
      setInvalid("business");
      businessRef.current?.focus();
      return;
    }
    if (!agentName.trim()) {
      setInvalid("agent");
      setIsAgentOpen(true);
      // The field may have to appear first.
      requestAnimationFrame(() => agentRef.current?.focus());
      return;
    }
    // The agreement box shows its own error and takes the focus.
    if (!form.checkValidity()) return;
    const ticked =
      new FormData(form).get("agreementVersion") === CURRENT_AGREEMENT?.version;
    onSubmit({
      businessName: isNewBusiness ? businessName.trim() : null,
      agreement: !asksAgreement ? "accepted" : ticked ? "ticked" : "missing",
      agent: {
        name: agentName.trim(),
        language,
        template: draft.template,
        tone: draft.tone,
      },
      site,
    });
  };

  const nameField = (
    <Field data-invalid={invalid === "agent"}>
      <FieldLabel htmlFor="agent-name">{t("agents.nameLabel")}</FieldLabel>
      <Input
        ref={agentRef}
        id="agent-name"
        name="name"
        dir={agentName ? "auto" : undefined}
        maxLength={100}
        autoComplete="off"
        placeholder={t("agents.create.start.namePlaceholder")}
        value={agentName}
        aria-invalid={invalid === "agent"}
        aria-describedby={
          invalid === "agent" ? "agent-name-error" : "agent-name-hint"
        }
        onChange={(event) => {
          onChange({ agentName: event.target.value });
          setInvalid(null);
        }}
      />
      {invalid === "agent" ? (
        <FieldError id="agent-name-error">
          {t("agents.create.start.nameError")}
        </FieldError>
      ) : (
        <FieldDescription id="agent-name-hint">
          {t("agents.create.start.nameHint")}
        </FieldDescription>
      )}
    </Field>
  );
  const languageAndTone = (
    <>
      <LanguageField
        idPrefix="create"
        value={language}
        onChange={(next) => onChange({ language: next })}
      />
      <ToneField value={draft.tone} onChange={(tone) => onChange({ tone })} />
    </>
  );

  return (
    <form
      noValidate
      aria-labelledby="create-step-heading"
      onSubmit={(event) => {
        event.preventDefault();
        submit(event.currentTarget);
      }}
    >
      <fieldset disabled={isPending} className="flex min-w-0 flex-col gap-6">
        <div className="flex flex-col gap-1.5">
          <StepHeading
            ref={headingRef}
            title={t("agents.create.start.title")}
          />
          <p className="text-muted-foreground flex min-w-0 items-center gap-3 text-sm">
            {site ? (
              <bdi dir="ltr" className="min-w-0 truncate">
                {siteHost(site)}
              </bdi>
            ) : (
              t("setup.details.noSite")
            )}
            <Button
              type="button"
              variant="link"
              aria-label={t("setup.details.changeSiteLabel")}
              className="h-6 max-md:min-h-11"
              onClick={onChangeSite}
            >
              {t("setup.details.changeSite")}
            </Button>
          </p>
        </div>

        {isNewBusiness ? (
          <BusinessNameField
            ref={businessRef}
            value={businessName}
            isInvalid={invalid === "business"}
            onChange={(value) => {
              onChange({ businessName: value });
              setInvalid(null);
            }}
          />
        ) : (
          nameField
        )}

        <div className="flex flex-col gap-2">
          <span id="create-template-label" className="text-sm font-medium">
            {t("agents.create.start.templateLabel")}
          </span>
          <ChoiceChips
            labelledBy="create-template-label"
            value={draft.template}
            onChange={(next) => onChange({ template: next })}
            options={AGENT_TEMPLATES.map((item) => {
              const Icon = TEMPLATE_ICONS[item.id];
              return {
                value: item.id,
                label: item.name[pageLanguage],
                description: item.tagline[pageLanguage],
                icon: <Icon aria-hidden />,
              };
            })}
          />
          {/* The picture beside the form shows them, where there is one. */}
          <p className="text-muted-foreground mt-1 text-sm text-pretty lg:sr-only">
            {t("setup.details.firstQuestions")}
            {": "}
            <bdi lang={language}>{template.questions[language].join(" ")}</bdi>
          </p>
        </div>

        {isNewBusiness ? (
          <Disclosure
            label={t("setup.details.agent")}
            summary={[
              agentName,
              t(`agents.create.language.${language}`),
              t(`agents.create.start.tone.${draft.tone}`),
            ]
              .filter(Boolean)
              .join(" · ")}
            open={isAgentOpen}
            onOpenChange={setIsAgentOpen}
            className="border-y"
            contentClassName="flex flex-col gap-5"
          >
            {nameField}
            {languageAndTone}
          </Disclosure>
        ) : (
          languageAndTone
        )}

        {asksAgreement && (
          <AgreementCheckbox
            // The terms changed meanwhile: the old tick does not count.
            key={errorCode(error) === AGREEMENT_CHANGED ? "changed" : "first"}
            id="setup-agreement"
          />
        )}

        <div className="flex flex-col gap-4">
          <SetupProblem error={error} plansHref={plansHref} />
          <Button type="submit" className="w-full sm:w-fit">
            {isPending && <Spinner aria-hidden />}
            {isPending
              ? t(`setup.creating.${phase}`)
              : t("agents.create.start.submit")}
          </Button>
          <span role="status" className="sr-only">
            {isPending && t(`setup.creating.${phase}`)}
          </span>
        </div>
      </fieldset>
    </form>
  );
}

function BusinessNameField({
  value,
  isInvalid,
  onChange,
  ref,
}: {
  readonly value: string;
  readonly isInvalid: boolean;
  readonly onChange: (value: string) => void;
  readonly ref: React.Ref<HTMLInputElement>;
}) {
  const { t } = useTranslation("dashboard");
  return (
    <Field data-invalid={isInvalid}>
      <FieldLabel htmlFor="business-name">
        {t("setup.details.businessName")}
      </FieldLabel>
      <Input
        ref={ref}
        id="business-name"
        name="organization"
        dir="auto"
        autoComplete="organization"
        maxLength={BUSINESS_NAME_MAX}
        value={value}
        aria-invalid={isInvalid}
        aria-describedby={
          isInvalid ? "business-name-error" : "business-name-hint"
        }
        onChange={(event) => onChange(event.target.value)}
      />
      {isInvalid ? (
        <FieldError id="business-name-error">
          {t("setup.details.businessNameError")}
        </FieldError>
      ) : (
        <FieldDescription
          id="business-name-hint"
          className="flex justify-between gap-3"
        >
          {t("setup.details.businessNameHint")}
          {value.length >= BUSINESS_NAME_COUNT_FROM && (
            <bdi dir="ltr" className="tabular-nums">
              {value.length}/{BUSINESS_NAME_MAX}
            </bdi>
          )}
        </FieldDescription>
      )}
    </Field>
  );
}
