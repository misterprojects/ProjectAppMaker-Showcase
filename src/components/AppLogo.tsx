interface AppLogoProps {
  className?: string;
}

export function AppLogo({ className = 'w-7 h-7' }: AppLogoProps) {
  return (
    <img
      src="/assets/aistudio/gas-appmaker_ea4484c5.png"
      alt="ProjectAppmaker Logo"
      className={`${className} object-contain rounded-lg`}
    />
  );
}
