import { buttonVariants } from "@components/ui/button";
import { cn } from "@shared/utils/utils";
import type { VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { Link } from "react-router";

type ButtonLinkProps = ComponentProps<typeof Link> & VariantProps<typeof buttonVariants>;

export default function ButtonLink({
    className,
    variant = "default",
    size = "default",
    ...props
}: ButtonLinkProps) {
    return (
        <Link
            className={cn(
                buttonVariants({
                    variant,
                    size,
                }),
                className,
            )}
            {...props}
        />
    );
}
