import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Time clock",
    short_name: "Time clock",
    start_url: "/kiosk",
    display: "fullscreen",
    orientation: "any",
    background_color: "#14263f",
    theme_color: "#14263f",
    icons: [{ src: "/apple-icon.png", sizes: "180x180", type: "image/png" }],
  };
}
