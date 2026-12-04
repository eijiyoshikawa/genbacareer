import { JOB_IMAGE_NOTICE } from "@/lib/default-job-images"

/**
 * イメージ写真（写真の無い求人に出す既定の写真）の隅に重ねる小さな注記。
 * 親要素は relative であること。位置は className で変えられる。
 */
export function JobImageNotice({
  className = "bottom-2 right-2",
}: {
  className?: string
}) {
  return (
    <span
      className={`pointer-events-none absolute ${className} bg-black/55 px-1.5 py-0.5 text-[10px] leading-none text-white`}
    >
      {JOB_IMAGE_NOTICE}
    </span>
  )
}
