import { LoadingState } from "./LoadingState";

export function TileCardSkeletonGrid({ label }: { label: string }) {
  return <LoadingState label={label} />;
}
