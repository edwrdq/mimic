/** Typing indicator: a small dot grid that pulses while a reply streams. */
export default function TypingDots() {
  return (
    <span className="typing-dots" aria-hidden="true">
      {Array.from({ length: 9 }, (_, i) => (
        <i key={i} style={{ animationDelay: `${(i % 3) * 120 + Math.floor(i / 3) * 60}ms` }} />
      ))}
    </span>
  );
}
