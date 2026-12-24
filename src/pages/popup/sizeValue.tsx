export function SizeValue({ size }: { size: string }) {
    const [value, unit] = size.split(" ");

    return (
        <span className="whitespace-nowrap tabular-nums" dir="ltr">
            <span className="text-[13px] font-semibold text-white">{value}</span>
            <span className="ms-0.5 text-[10.5px] text-zinc-500">{unit}</span>
        </span>
    );
}
