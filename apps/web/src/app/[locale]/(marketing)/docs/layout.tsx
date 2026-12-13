import { SupportWidget } from "~/modules/marketing/support/support-widget";

/** The help center index and every article share Wasil's own widget. */
export default function DocsLayout(props: { children: React.ReactNode }) {
  return (
    <>
      {props.children}
      <SupportWidget />
    </>
  );
}
