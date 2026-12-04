const colorShades = ['50', '100', '200', '300', '400', '500', '600', '700', '800', '900', '950'];

const themeColor = (name) => Object.fromEntries(
  colorShades.map((shade) => [
    shade,
    `rgb(var(--color-${name}-${shade}) / <alpha-value>)`,
  ]),
);

/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      fontFamily: {
        mono: ['var(--mono)'],
      },
      fontSize: {
        '2xs': ['0.6875rem', { lineHeight: '1rem' }],
      },
      colors: {
        amber: themeColor('amber'),
        blue: themeColor('blue'),
        cyan: themeColor('cyan'),
        emerald: themeColor('emerald'),
        green: themeColor('green'),
        orange: themeColor('orange'),
        pink: themeColor('pink'),
        red: themeColor('red'),
        sky: themeColor('sky'),
        slate: themeColor('slate'),
        violet: themeColor('violet'),
        yellow: themeColor('yellow'),
      },
    },
  },
  plugins: [],
};
