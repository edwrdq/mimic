import { notFound } from "next/navigation";
import { listChats } from "@/lib/chat";
import { getPersona } from "@/lib/ingest";
import ChatClient from "./ChatClient";

export const dynamic = "force-dynamic";

export default async function ChatPage({ params }: { params: Promise<{ id: string }> }) {
  const p = getPersona(Number((await params).id));
  if (!p) notFound();
  return <ChatClient persona={{ id: p.id, name: p.name }} chats={listChats(p.id)} />;
}
