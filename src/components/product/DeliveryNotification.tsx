import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth-store";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Package, Truck, CheckCircle, XCircle, Bell } from "lucide-react";
import { toast } from "sonner";

export function DeliveryNotification() {
  const { user } = useAuth();
  return user ? <CustomerNotifications key={user.id} userId={user.id} /> : null;
}

function CustomerNotifications({ userId }: { userId: string }) {
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const { data: notifications = [] } = useQuery({
    queryKey: ["delivery-notifications", userId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("delivery_notifications")
        .select("*")
        .or(`user_id.eq.${userId},user_id.is.null`)
        .order("sent_at", { ascending: false })
        .limit(10);
      if (error) throw error;
      return data ?? [];
    },
  });

  const unread = notifications.filter((n) => !n.read_at).length;
  const markAsRead = useMutation({
    mutationFn: async (id: string) => {
      const { data, error } = await supabase
        .from("delivery_notifications")
        .update({ read_at: new Date().toISOString() })
        .eq("id", id)
        .select("id")
        .single();
      if (error || !data) throw new Error("Notification update failed");
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["delivery-notifications", userId] });
    },
    onError: () => toast.error("Could not mark notification as read."),
  });

  const getIcon = (eventType: string) => {
    switch (eventType) {
      case "shipped":
        return <Truck className="size-5 text-blue-500" />;
      case "out_for_delivery":
        return <Package className="size-5 text-amber-500" />;
      case "delivered":
        return <CheckCircle className="size-5 text-green-500" />;
      case "failed":
        return <XCircle className="size-5 text-destructive" />;
      default:
        return <Bell className="size-5 text-muted-foreground" />;
    }
  };

  if (notifications.length === 0) return null;

  return (
    <div className="fixed bottom-4 right-4 z-50 max-w-sm">
      <button
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        className="relative rounded-full bg-brand text-brand-foreground p-4 shadow-lg hover:bg-accent-cyan transition-colors"
        aria-label="Notifications"
      >
        <Bell className="size-6" />
        {unread > 0 && (
          <span className="absolute -top-1 -right-1 grid size-6 place-items-center rounded-full bg-destructive text-xs font-bold text-white">
            {unread}
          </span>
        )}
      </button>
      {open && (
        <div className="absolute bottom-14 right-0 w-80 rounded-2xl bg-white shadow-xl ring-1 ring-border p-4 space-y-2 max-h-96 overflow-y-auto">
          <h3 className="font-display text-sm font-bold uppercase tracking-widest">
            Notifications
          </h3>
          {notifications.map((n) => (
            <div
              key={n.id}
              className={`rounded-xl p-3 ${!n.read_at ? "bg-brand-soft/30" : "bg-muted/20"}`}
            >
              <div className="flex items-start gap-3">
                {getIcon(n.event_type)}
                <div className="flex-1">
                  <p className="text-sm font-medium">{n.title}</p>
                  <p className="text-xs text-muted-foreground">{n.message}</p>
                  <p className="text-[10px] text-muted-foreground mt-1">
                    {new Date(n.sent_at).toLocaleString()}
                  </p>
                </div>
                {!n.read_at && (
                  <button
                    onClick={() => markAsRead.mutate(n.id)}
                    disabled={markAsRead.isPending}
                    className="text-[10px] text-brand hover:underline shrink-0"
                  >
                    Mark read
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
