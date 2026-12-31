/**
 * A typed name on two lines at most. Its own language decides which end is
 * cut, while it still starts where the page starts. The padding is room for
 * the dots, which the two-line limit would cut off (as in the agent header).
 */
export function TwoLines({ children }: { children: React.ReactNode }) {
  return (
    <span
      dir="auto"
      className="-me-3 line-clamp-2 pe-3 [text-align:-webkit-match-parent] [text-align:match-parent] break-words whitespace-normal"
    >
      {children}
    </span>
  );
}
