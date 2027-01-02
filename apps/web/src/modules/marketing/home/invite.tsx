import Image from "next/image";

import { cn } from "@workspace/ui";

import { getLocale, getTranslation } from "~/lib/i18n";
import { getCompanyIdentity } from "~/modules/marketing/layout/footer/company";
import site from "~/modules/marketing/layout/site.module.css";
import { LazyInviteForm } from "~/modules/marketing/waitlist/lazy-waitlist-form";

import env from "../../../../env.config";
import handover from "../../../assets/home/handover.webp";
import styles from "./home.module.css";
import { Rich } from "./rich";

/** The end of the page: the invite form every "Request an invite" leads to. */
export const Invite = async () => {
  const { t } = await getTranslation({ ns: "marketing" });
  const { supportEmail } = getCompanyIdentity(env, await getLocale());

  return (
    <section
      id="waitlist"
      aria-labelledby="waitlist-title"
      className={styles.section}
    >
      <div className={cn(site.frame, styles.bye)}>
        <div className={styles.head}>
          <h2 id="waitlist-title">
            <Rich k="landing.final.title" />
          </h2>
          <p className={styles.say}>{t("landing.final.body")}</p>
          {supportEmail && (
            // The form is built in the browser: without JavaScript this is the way in.
            <noscript>
              <p className={styles.write}>
                {t("waitlist.noScript")}{" "}
                <a href={`mailto:${supportEmail}`} dir="ltr">
                  {supportEmail}
                </a>
              </p>
            </noscript>
          )}
          <LazyInviteForm className={styles.formPlace} />
        </div>
        <div className={styles.pic}>
          <Image src={handover} alt={t("landing.final.alt")} unoptimized />
        </div>
      </div>
    </section>
  );
};
