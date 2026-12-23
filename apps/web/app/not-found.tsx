import type { Metadata } from "next";
import { NotFoundMessage } from "./_components/NotFoundMessage";

export const metadata: Metadata = { title: "找不到這一頁" };

export default function NotFound() {
  return (
    <main>
      <NotFoundMessage title="找不到這一頁" />
    </main>
  );
}
