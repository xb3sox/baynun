import * as React from "react";
import { Section } from "react-email";

import { getTranslation } from "@workspace/i18n/server";

import { appointmentTime } from "../utils/period";
import { personal, shortName, unbroken } from "../utils/personal";
import { Layout } from "./_components/layout/layout";
import { Heading, Message, Text } from "./_components/text";

import type { CommonEmailProps, EmailTemplate, EmailVariables } from "../types";

type Props = EmailVariables[typeof EmailTemplate.APPOINTMENT_NOTICE] &
  CommonEmailProps;

const KEY = "appointmentNotice.email";

/** Longer names are cut in the subject, which an inbox shows on one line. */
const NAME_IN_SUBJECT = 25;

/**
 * A customer notice for a staff action on an appointment request (issue
 * #145). It is the business's own email: no Baynun logo or footer.
 */
export const AppointmentNotice = async (props: Props) => {
  const { body, appointment, locale } = props;
  const { t, i18n } = await getTranslation({ locale, ns: "common" });
  const stands =
    appointment?.status === "confirmed" ||
    appointment?.status === "rescheduled";
  // Only an appointment that stands has a time to come at.
  const time =
    stands && appointment.at
      ? appointmentTime(appointment.at, appointment.timeZone, i18n.language)
      : null;
  const title = appointment
    ? t(`${KEY}.${appointment.status}`, { store: personal(appointment.store) })
    : t(`${KEY}.subject`);

  // The stored notice says it all: use it when there is no more to go by.
  if (!appointment || (stands && !time)) {
    return (
      <Layout locale={i18n.language} preview={personal(body)}>
        <Heading>{title}</Heading>
        {/* In the customer's language, which may not be the email's. */}
        <Message boxed className="mb-0">
          {body}
        </Message>
      </Layout>
    );
  }

  const next = t(`${KEY}.next`);

  return (
    <Layout
      locale={i18n.language}
      preview={time ? `${time.day} · ${time.hour}` : next}
    >
      <Heading>{title}</Heading>
      {time && (
        <Section className="e-box bg-muted mb-5 rounded-lg px-4 py-4">
          <Text className="font-heading mb-0 text-[18px] leading-[30px]">
            {unbroken(time.day)}
          </Text>
          <Text className="mb-0">
            {time.hour} · {time.zone}
          </Text>
          {appointment.service?.trim() && (
            <Text muted className="mb-0">
              {personal(appointment.service)}
            </Text>
          )}
        </Section>
      )}
      <Text muted className="mb-0">
        {next}
      </Text>
    </Layout>
  );
};

AppointmentNotice.subject = async ({ appointment, locale }: Props) => {
  const { t } = await getTranslation({ locale, ns: "common" });
  if (!appointment) return t(`${KEY}.subject`);
  return t(`${KEY}.${appointment.status}`, {
    store: personal(shortName(appointment.store, NAME_IN_SUBJECT)),
  });
};

AppointmentNotice.PreviewProps = {
  body: "تم تأكيد موعدك لـقص شعر: الخميس، 3 يناير 2030 في 1:30 م (التوقيت العربي الرسمي).",
  appointment: {
    store: "متجر الريف",
    status: "confirmed",
    service: "قص شعر",
    at: "2030-01-03T10:30:00.000Z",
    timeZone: "Asia/Riyadh",
  },
  locale: "ar",
} satisfies Props;

export default AppointmentNotice;
