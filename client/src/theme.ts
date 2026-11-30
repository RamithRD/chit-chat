import {
  createTheme,
  type CSSVariablesResolver,
  type MantineColorsTuple,
} from '@mantine/core';

const vscode: MantineColorsTuple = [
  '#e6f4fd',
  '#c2e2f7',
  '#99cdf0',
  '#66b5e8',
  '#3a9fe0',
  '#1a8ad4',
  '#007acc',
  '#0069b0',
  '#005a96',
  '#00487a',
];

const dark: MantineColorsTuple = [
  '#d4d4d4',
  '#bbbbbb',
  '#9d9d9d',
  '#8f8f8f',
  '#333333',
  '#2d2d2d',
  '#252526',
  '#1e1e1e',
  '#181818',
  '#111111',
];

export const theme = createTheme({
  colors: { vscode, dark },
  primaryColor: 'vscode',
  primaryShade: 6,
});

export const cssVariablesResolver: CSSVariablesResolver = () => ({
  variables: {},
  light: {},
  dark: { '--mantine-color-error': 'var(--mantine-color-red-5)' },
});
