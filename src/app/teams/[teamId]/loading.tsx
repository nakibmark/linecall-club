import { TeamBodySkeleton } from "@/components/skeleton";

export default function TeamTabLoading() {
  return (
    <div role="status" aria-label="Loading">
      <TeamBodySkeleton />
    </div>
  );
}
