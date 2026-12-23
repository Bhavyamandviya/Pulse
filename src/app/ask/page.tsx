import { AskView } from "@/components/ask/AskView";
import { NavBar } from "@/components/ui";

export default function AskPage() {
  return (
    <>
      <NavBar active="ask" />
      <main className="w-full px-5 py-6">
        <AskView />
      </main>
    </>
  );
}
