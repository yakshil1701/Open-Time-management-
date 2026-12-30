// Previous / next. The button or link around it carries the words (aria-label).
export const Chevron = ({ back = false }: { back?: boolean }) => (
  <svg aria-hidden viewBox="0 0 24 24" className="mx-auto size-4" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <path d={back ? "m15 6-6 6 6 6" : "m9 6 6 6-6 6"} />
  </svg>
);
