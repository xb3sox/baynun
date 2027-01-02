/** What `isolate` put marks around: a website address in a sentence. */
const ISOLATED = /\u2068([^\u2069]*)\u2069/;

/**
 * A sentence whose website addresses stay in one piece: a browser breaks a
 * line at a hyphen, and half an address reads as another one. An address
 * wider than the line still wraps.
 */
export function HostText({ children }: { readonly children: string }) {
  return children.split(ISOLATED).map((part, index) =>
    index % 2 === 1 ? (
      // On two lines, it stays on the sentence's side in Arabic too.
      <bdi key={index} className="inline-block max-w-full rtl:text-right">
        {part}
      </bdi>
    ) : (
      part
    ),
  );
}
