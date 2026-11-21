// Used by Next.js only. vite.config.ts passes an inline PostCSS config so Vite
// keeps using @tailwindcss/vite and never runs Tailwind twice.
export default { plugins: { "@tailwindcss/postcss": {} } };
