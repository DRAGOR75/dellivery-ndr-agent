import { WhatsAppChat } from "@/components/chat/WhatsAppChat";

export default async function ChatPage({
  params,
}: {
  params: Promise<{ conversationId: string }>;
}) {
  const { conversationId } = await params;
  return <WhatsAppChat conversationId={conversationId} />;
}
