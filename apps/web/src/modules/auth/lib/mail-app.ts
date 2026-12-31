interface MailApp {
  readonly name: string;
  readonly href: string;
}

const MAIL_APPS: readonly (MailApp & { readonly hosts: readonly string[] })[] =
  [
    {
      name: "Gmail",
      href: "https://mail.google.com/mail/",
      hosts: ["gmail.com", "googlemail.com"],
    },
    {
      name: "Outlook",
      href: "https://outlook.live.com/mail/",
      hosts: [
        "outlook.com",
        "outlook.sa",
        "hotmail.com",
        "live.com",
        "msn.com",
      ],
    },
    {
      name: "Yahoo Mail",
      href: "https://mail.yahoo.com/",
      hosts: ["yahoo.com", "ymail.com"],
    },
    {
      name: "iCloud Mail",
      href: "https://www.icloud.com/mail/",
      hosts: ["icloud.com", "me.com", "mac.com"],
    },
  ];

/**
 * Where to read the email, when the address gives it away. A web page cannot
 * open somebody's mail app without starting a new message, so any other
 * address gets no button. The address itself never goes into the link.
 */
export const mailAppFor = (email: string): MailApp | undefined => {
  const host = email.trim().toLowerCase().split("@").at(-1);
  return MAIL_APPS.find(({ hosts }) => hosts.some((name) => name === host));
};
