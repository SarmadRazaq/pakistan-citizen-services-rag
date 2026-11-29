import { Suspense } from "react";

import { ChatFallback, ChatView } from "@/components/chat/ChatView";

export default function AskPage() {
  // ChatView reads the open chat from the URL (?c=<id>), which needs a Suspense boundary.
  return (
    <Suspense fallback={<ChatFallback />}>
      <ChatView />
    </Suspense>
  );
}
