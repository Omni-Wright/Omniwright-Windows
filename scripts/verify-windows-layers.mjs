import { execFileSync } from "node:child_process";

// Query the native accessibility provider independently of the browser's ARIA snapshot.
export function verifyWindowsLayers() {
  if (!process.env.OMNIWRIGHT_QA_PID) return;
  const controls = execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `
        $ErrorActionPreference = "Stop"
        Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
        $root = [Windows.Automation.AutomationElement]::RootElement
        $condition = [Windows.Automation.PropertyCondition]::new(
          [Windows.Automation.AutomationElement]::ProcessIdProperty, [int]$env:OMNIWRIGHT_QA_PID)
        $windows = $root.FindAll([Windows.Automation.TreeScope]::Children, $condition)
        if (!$windows.Count) { throw "No Omniwright UI Automation window" }
        foreach ($name in "Find layer","Canvas layers","Close") {
          $byName = [Windows.Automation.PropertyCondition]::new(
            [Windows.Automation.AutomationElement]::NameProperty, $name)
          $found = $false
          foreach ($window in $windows) {
            foreach ($el in $window.FindAll([Windows.Automation.TreeScope]::Descendants, $byName)) {
              if ($el.Current.IsEnabled -and $el.Current.IsKeyboardFocusable) {
                "$name $($el.Current.ControlType.ProgrammaticName)"
                $found = $true
                break
              }
            }
          }
          if (!$found) { throw "Cannot reach $name in Windows UI Automation" }
        }
      `,
    ],
    { encoding: "utf8", windowsHide: true, timeout: 30000 },
  );
  console.log("Windows UI Automation", controls.trim());
}
