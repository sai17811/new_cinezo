import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
export function useLive(
  path: string | undefined,
  query: string,
  id: string | undefined,
) {
  const client = useQueryClient();
  useEffect(() => {
    if (!path || !id) return;
    const stream = new EventSource("/api/v1" + path);
    stream.onmessage = () =>
      void client.invalidateQueries({ queryKey: [query, id] });
    return () => stream.close();
  }, [client, path, id, query]);
}
