import { clsx } from 'clsx';

interface SpinnerProps {
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

export function Spinner({ size = 'md', className }: SpinnerProps) {
  return (
    <div
      className={clsx(
        'animate-spin rounded-full border-t-2 border-blue-500 border-r-transparent',
        size === 'sm' && 'h-4 w-4 border-2',
        size === 'md' && 'h-8 w-8 border-2',
        size === 'lg' && 'h-12 w-12 border-4',
        className,
      )}
    />
  );
}

export function PageSpinner() {
  return (
    <div className="flex h-64 items-center justify-center">
      <Spinner size="lg" />
    </div>
  );
}
