export const workflowSteps = {
  add: {
    title: "Add scans",
    description: "Choose T1, T1ce, T2, and FLAIR scans from the same person.",
  },
  confirm: {
    title: "Confirm the files",
    description: "Check the scan types. The app prepares the scans for analysis.",
  },
  analyze: {
    title: "Run analysis",
    description: "Swin-EVDNet predicts the highlighted area and estimates uncertainty.",
  },
  review: {
    title: "Review results",
    description: "Explore the MRI overlays, check the measurements, and download the mask.",
  },
};
