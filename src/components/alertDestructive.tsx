import { AlertCircleIcon, X } from "lucide-react";

import { Alert, AlertAction, AlertTitle } from "@/components/ui/alert";

import { Button } from "./ui/button";

export function AlertDestructive({ title, onClose }: { title: string; onClose?: () => void }) {
    return (
        <div className="fixed top-1/20 right-1/20 z-50 flex items-center justify-center px-4">
            <Alert variant="destructive">
                <AlertCircleIcon />
                <AlertTitle className="text-base">{title}</AlertTitle>
                <AlertAction>
                    <Button variant="link" onClick={onClose} size="icon-xs">
                        <X />
                    </Button>
                </AlertAction>
            </Alert>
        </div>
    );
}
