import { useState, useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth-store";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Send, X, MessageCircle } from "lucide-react";
import { toast } from "sonner";

export function ChatWidget() {
  const { user } = useAuth();
  return user ? <CustomerChat key={user.id} userId={user.id} /> : null;
}

function CustomerChat({ userId }: { userId: string }) {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const qc = useQueryClient();

  const {
    data: messages = [],
    isError,
    isLoading,
  } = useQuery({
    queryKey: ["chat-messages", userId],
    enabled: open,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("chat_messages")
        .select("*")
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) throw error;
      return (data ?? []).reverse();
    },
  });

  useEffect(() => {
    if (!open) return;
    const channel = supabase
      .channel(`chat-messages-${userId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "chat_messages",
          filter: `user_id=eq.${userId}`,
        },
        () => {
          void qc.invalidateQueries({ queryKey: ["chat-messages", userId] });
        },
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [open, qc, userId]);

  const sendMessage = useMutation({
    mutationFn: async (message: string) => {
      const { error } = await supabase.from("chat_messages").insert({
        user_id: userId,
        message,
        sender_type: "customer",
      });
      if (error) throw error;
    },
    onSuccess: (_, message) => {
      setInput((current) => (current.trim() === message ? "" : current));
      void qc.invalidateQueries({ queryKey: ["chat-messages", userId] });
      toast.success("Message sent!");
    },
    onError: () => toast.error("Could not send your message. Please try again."),
  });

  const send = () => {
    if (input.trim() && !sendMessage.isPending) sendMessage.mutate(input.trim());
  };

  return (
    <>
      <button
        onClick={() => setOpen(!open)}
        className="fixed bottom-4 left-4 z-50 grid size-14 place-items-center rounded-full bg-brand text-brand-foreground shadow-lg hover:bg-accent-cyan transition-colors"
        aria-label="Open chat"
      >
        <MessageCircle className="size-6" />
      </button>
      {open && (
        <div
          className="fixed bottom-20 left-4 z-50 w-80 rounded-2xl bg-white shadow-xl ring-1 ring-border flex flex-col"
          style={{ height: "420px" }}
        >
          <div className="flex items-center justify-between p-4 border-b border-border">
            <h3 className="font-display text-sm font-bold uppercase">Customer Support</h3>
            <button
              onClick={() => setOpen(false)}
              className="text-muted-foreground hover:text-foreground"
            >
              <X className="size-4" />
            </button>
          </div>
          <ScrollArea className="flex-1 p-4 space-y-3 overflow-y-auto">
            {isError && <p className="text-sm text-destructive">Could not load messages.</p>}
            {isLoading && <p className="text-sm text-muted-foreground">Loading messages…</p>}
            {!isLoading && !isError && messages.length === 0 && (
              <p className="text-xs text-muted-foreground text-center py-4">
                Send a message to our support team.
              </p>
            )}
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex ${msg.sender_type === "customer" ? "justify-end" : "justify-start"}`}
              >
                <div
                  className={`max-w-[80%] rounded-2xl px-3 py-2 text-sm ${
                    msg.sender_type === "customer"
                      ? "bg-brand text-brand-foreground"
                      : "bg-muted text-foreground"
                  }`}
                >
                  <p>{msg.message}</p>
                  <p className="text-[10px] opacity-70 mt-1">
                    {new Date(msg.created_at).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </p>
                </div>
              </div>
            ))}
          </ScrollArea>
          <div className="border-t border-border p-3">
            <div className="flex gap-2">
              <Input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && send()}
                placeholder="Type a message…"
                className="flex-1"
              />
              <Button
                size="sm"
                onClick={send}
                disabled={sendMessage.isPending}
                className="rounded-full"
              >
                <Send className="size-4" />
              </Button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export function ChatButton({ orderId }: { orderId?: string }) {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);

  if (!user) return null;

  return (
    <button
      onClick={() => setOpen(!open)}
      className="fixed bottom-4 right-4 z-50 grid size-12 place-items-center rounded-full bg-brand text-brand-foreground shadow-lg hover:bg-accent-cyan transition-colors"
      aria-label="Chat with support"
    >
      <MessageCircle className="size-5" />
    </button>
  );
}
