/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      fontFamily: { sans: ['"Plus Jakarta Sans"', "system-ui", "sans-serif"] },
      colors: {
        page: "#F3F6F5",
        surface: "#FFFFFF",
        line: "#DCE3E0",
        ink: { DEFAULT: "#17212B", soft: "#4B5A63", mute: "#7F8C93" },
        // Eceran = hijau pandan, Grosir = kuning kunyit. Warna ini selalu menandai tingkat harga yang aktif.
        pandan: { 50: "#E7F4EF", 100: "#CDE9DE", 500: "#13906F", 600: "#0E7A5F", 700: "#0A5E49" },
        kunyit: { 50: "#FBF2DC", 100: "#F5E2B0", 500: "#D99A12", 600: "#B47C06", 700: "#8A5E03" },
        cabai: { 50: "#FBEAE8", 500: "#C2362F", 600: "#A42A24" },
      },
      boxShadow: { lift: "0 1px 0 rgba(23,33,43,.06), 0 8px 24px -12px rgba(23,33,43,.25)" },
    },
  },
  plugins: [],
};
