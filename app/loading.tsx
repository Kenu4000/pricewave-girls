import { NavigationLoadingNotice } from "@/components/NavigationLoadingNotice";

// Also cover uncached route entry and browser history navigation where
// no link click initiated the transition.
export default function Loading() {
  return <NavigationLoadingNotice fallback />;
}
