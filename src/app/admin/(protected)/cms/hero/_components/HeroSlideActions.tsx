"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  deleteHeroSlide,
  moveHeroSlide,
  setHeroSlideVisibility,
} from "../../../../_actions/hero-slides";

// Action With Toast And Refresh
function useSlideAction() {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const run = (action: () => Promise<{ success: boolean; message: string }>) =>
    startTransition(async () => {
      const result = await action();
      if (result.success) toast.success(result.message);
      else toast.error(result.message);
      router.refresh();
    });
  return { isPending, run };
}

export function MoveSlideButtons({
  id,
  label,
  isFirst,
  isLast,
}: {
  id: string;
  label: string;
  isFirst: boolean;
  isLast: boolean;
}) {
  const { isPending, run } = useSlideAction();
  return (
    <div className="flex gap-1">
      <Button
        type="button"
        size="icon"
        variant="outline"
        disabled={isPending || isFirst}
        onClick={() => run(() => moveHeroSlide(id, "up"))}
        aria-label={`Przesuń wyżej: ${label}`}
      >
        <ArrowUp className="size-4" />
      </Button>
      <Button
        type="button"
        size="icon"
        variant="outline"
        disabled={isPending || isLast}
        onClick={() => run(() => moveHeroSlide(id, "down"))}
        aria-label={`Przesuń niżej: ${label}`}
      >
        <ArrowDown className="size-4" />
      </Button>
    </div>
  );
}

export function SlideVisibilityButton({ id, isVisible }: { id: string; isVisible: boolean }) {
  const { isPending, run } = useSlideAction();
  return (
    <button
      type="button"
      disabled={isPending}
      onClick={() => run(() => setHeroSlideVisibility(id, !isVisible))}
      title={isVisible ? "Kliknij, aby ukryć" : "Kliknij, aby pokazać"}
      className={`cursor-pointer rounded-full px-2 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
        isVisible ? "bg-green-100 text-green-800" : "bg-gray-100 text-gray-600"
      }`}
    >
      {isVisible ? "Widoczny" : "Ukryty"}
    </button>
  );
}

export function DeleteSlideButton({ id, label }: { id: string; label: string }) {
  const [isOpen, setIsOpen] = useState(false);
  const { isPending, run } = useSlideAction();
  return (
    <>
      <Button type="button" size="sm" variant="destructive" onClick={() => setIsOpen(true)}>
        Usuń
      </Button>
      <Dialog open={isOpen} onOpenChange={setIsOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Usunąć slajd?</DialogTitle>
            <DialogDescription>
              Slajd „{label}” i jego zdjęcia zostaną trwale usunięte. Aby tylko zdjąć go ze strony,
              użyj przycisku „Widoczny”.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setIsOpen(false)}>
              Anuluj
            </Button>
            <Button
              variant="destructive"
              disabled={isPending}
              onClick={() =>
                run(async () => {
                  const result = await deleteHeroSlide(id);
                  setIsOpen(false);
                  return result;
                })
              }
            >
              {isPending ? "Usuwanie..." : "Usuń slajd"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
