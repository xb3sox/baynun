import { Img, Text } from "react-email";

import { BRAND } from "@workspace/shared/constants";

interface HeaderProps {
  readonly origin: string;
}

export const Header = ({ origin }: HeaderProps) => {
  return (
    <div className="mb-10 flex items-center gap-3">
      <Img
        src={`${origin}/images/logo.png`}
        alt={BRAND.name}
        height={45}
        width={45}
      />
      <Text className="m-0 text-2xl font-bold">{BRAND.name}</Text>
    </div>
  );
};
