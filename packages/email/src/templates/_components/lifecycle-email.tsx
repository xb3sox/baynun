import * as React from "react";
import { Heading, Link, Preview, Text } from "react-email";

import { getOrigin } from "@workspace/shared/utils";

import { Button } from "./button";
import { Layout } from "./layout/layout";

interface LifecycleEmailProps {
  readonly locale?: string;
  /** The one primary action. Its origin also sources the logo. */
  readonly url: string;
  readonly preview: string;
  readonly heading: string;
  readonly body: string;
  readonly note?: string;
  readonly cta: string;
  /** A muted opt-out line under the note (marketing email, issue #582). */
  readonly unsubscribe?: { readonly url: string; readonly label: string };
}

/**
 * Shared shell for the lifecycle set (issue #127): a heading, one paragraph,
 * one primary button and an optional muted note. Copy follows docs/BRAND.md §7.
 */
export const LifecycleEmail = ({
  locale,
  url,
  preview,
  heading,
  body,
  note,
  cta,
  unsubscribe,
}: LifecycleEmailProps) => (
  <Layout origin={getOrigin(url)} locale={locale}>
    <Preview>{preview}</Preview>
    <Heading className="leading-tight tracking-tight">{heading}</Heading>
    <Text>{body}</Text>
    <Button href={url}>{cta}</Button>
    {note && <Text className="text-muted-foreground">{note}</Text>}
    {unsubscribe && (
      <Text className="text-muted-foreground">
        <Link href={unsubscribe.url}>{unsubscribe.label}</Link>
      </Text>
    )}
  </Layout>
);
