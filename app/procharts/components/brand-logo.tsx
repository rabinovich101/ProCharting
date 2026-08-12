export const PROCHARTING_LOGO_SRC = '/procharts_logo_transparent_vector.svg';

export function ProChartingLogo({ className }: { className: string }) {
  return (
    <img
      aria-hidden="true"
      className={className}
      src={PROCHARTING_LOGO_SRC}
      alt=""
      draggable={false}
    />
  );
}
