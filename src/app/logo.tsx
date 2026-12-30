// Your logo: replace public/logo.svg with your own (any size, about 3 to 4 times as wide as it is tall, on a transparent background,
// readable on white), and change the alt text. It's used on every page, the kiosk and its screensaver.
export function Logo({ className }: { className: string }) {
  // eslint-disable-next-line @next/next/no-img-element -- a small local image; next/image adds nothing here
  return <img src="/logo.svg" width={228} height={66} alt="Staff Timeclock" className={`h-auto ${className}`} />;
}
