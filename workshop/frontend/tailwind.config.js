/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        brand: { dark: '#113F30', primary: '#186349', light: '#E3EFE9' },
        surface: { bg: '#F6F8F7', card: '#FFFFFF', border: '#E2E8F0' },
        status: { debt: '#D97706', unpaid: '#E11D48', paid: '#059669' },
      },
      boxShadow: { soft: '0 12px 35px rgba(17,63,48,.07)' },
    },
  },
  plugins: [],
};
