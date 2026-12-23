import { useEffect, useState } from "preact/hooks";
import { isNarrowScreen, MOBILE_MEDIA_QUERY } from "../lib/util";

/** isNarrowScreen(), kept current as the window is resized or rotated. */
export function useNarrowScreen(): boolean {
  const [narrow, setNarrow] = useState(isNarrowScreen);
  useEffect(() => {
    const query = window.matchMedia(MOBILE_MEDIA_QUERY);
    const update = () => setNarrow(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return narrow;
}
