param(
    [string]$StatusUri = 'http://127.0.0.1:43127/api/status',
    [string]$RefreshUri = 'http://127.0.0.1:43127/api/refresh-balance',
    [switch]$StartExpanded,
    [switch]$StartRight
)

$ErrorActionPreference = 'Stop'
$projectDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$logPath = Join-Path $projectDir 'dock-error.log'

Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName PresentationCore
Add-Type -AssemblyName WindowsBase
Add-Type -AssemblyName System.Windows.Forms

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class CodexTokenDockNative
{
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [DllImport("user32.dll")]
    public static extern bool SetProcessDPIAware();

    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);

    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool RegisterHotKey(IntPtr hWnd, int id, uint modifiers, uint virtualKey);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool UnregisterHotKey(IntPtr hWnd, int id);

    [DllImport("user32.dll")]
    public static extern bool SetWindowPos(
        IntPtr hWnd,
        IntPtr hWndInsertAfter,
        int X,
        int Y,
        int cx,
        int cy,
        uint flags);

    public static IntPtr FindLargestVisibleWindow(int[] processIds)
    {
        var allowed = new HashSet<uint>();
        foreach (var processId in processIds) allowed.Add((uint)processId);

        IntPtr best = IntPtr.Zero;
        long bestArea = 0;
        EnumWindows((hWnd, lParam) =>
        {
            uint processId;
            GetWindowThreadProcessId(hWnd, out processId);
            if (!allowed.Contains(processId) || !IsWindowVisible(hWnd)) return true;

            RECT rect;
            if (!GetWindowRect(hWnd, out rect)) return true;
            int width = rect.Right - rect.Left;
            int height = rect.Bottom - rect.Top;
            if (width < 700 || height < 450) return true;

            long area = (long)width * (long)height;
            if (area > bestArea)
            {
                best = hWnd;
                bestArea = area;
            }
            return true;
        }, IntPtr.Zero);
        return best;
    }
}
'@

try {
    $createdNew = $false
    $mutex = [System.Threading.Mutex]::new($true, 'Local\CodexTokenPanelDock', [ref]$createdNew)
    if (-not $createdNew) {
        exit 0
    }

    [CodexTokenDockNative]::SetProcessDPIAware() | Out-Null

    $xaml = [System.IO.File]::ReadAllText((Join-Path $projectDir 'dock.xaml'), [System.Text.Encoding]::UTF8)
    $window = [System.Windows.Markup.XamlReader]::Parse($xaml)

    function Ui([string]$name) {
        return $window.FindName($name)
    }

    $ui = @{
        CompactStatusDot = Ui 'CompactStatusDot'
        CompactBalance = Ui 'CompactBalance'
        CompactTokens = Ui 'CompactTokens'
        CompactContext = Ui 'CompactContext'
        CompactCache = Ui 'CompactCache'
        BottomModeButton = Ui 'BottomModeButton'
        CompactLatency = Ui 'CompactLatency'
        CompactGlyph = Ui 'CompactGlyph'
        CompactView = Ui 'CompactView'
        ExpandedView = Ui 'ExpandedView'
        RightView = Ui 'RightView'
        RightModeButton = Ui 'RightModeButton'
        RightStatusDot = Ui 'RightStatusDot'
        RightBalance = Ui 'RightBalance'
        RightBalanceMeta = Ui 'RightBalanceMeta'
        RightTokens = Ui 'RightTokens'
        RightTokensSub = Ui 'RightTokensSub'
        RightContext = Ui 'RightContext'
        RightContextSub = Ui 'RightContextSub'
        RightCache = Ui 'RightCache'
        RightOutput = Ui 'RightOutput'
        RightReasoning = Ui 'RightReasoning'
        RightEstimate = Ui 'RightEstimate'
        RightUpdate = Ui 'RightUpdate'
        ExpStatusDot = Ui 'ExpStatusDot'
        ExpBalance = Ui 'ExpBalance'
        ExpBalanceMeta = Ui 'ExpBalanceMeta'
        ExpUpdate = Ui 'ExpUpdate'
        ExpTokens = Ui 'ExpTokens'
        ExpTokensSub = Ui 'ExpTokensSub'
        ExpContext = Ui 'ExpContext'
        ExpContextSub = Ui 'ExpContextSub'
        ExpCache = Ui 'ExpCache'
        ExpInputs = Ui 'ExpInputs'
        ExpOutput = Ui 'ExpOutput'
        ExpOutputSub = Ui 'ExpOutputSub'
        ExpEstimate = Ui 'ExpEstimate'
        ShellBorder = Ui 'ShellBorder'
        RefreshMenuItem = Ui 'RefreshMenuItem'
        ExpandMenuItem = Ui 'ExpandMenuItem'
        ExitMenuItem = Ui 'ExitMenuItem'
    }

    $green = [System.Windows.Media.BrushConverter]::new().ConvertFromString('#0F9F6E')
    $amber = [System.Windows.Media.BrushConverter]::new().ConvertFromString('#D97706')
    $gray = [System.Windows.Media.BrushConverter]::new().ConvertFromString('#98A2B3')
    $yen = [string][char]0x00A5
    $script:expanded = $false
    $script:dockMode = 'bottom'
    $script:windowHandle = [IntPtr]::Zero
    $script:lastStatus = $null
    $script:hotkeyId = 17173
    $script:hotkeyRegistered = $false
    $script:hotkeyLabel = 'Ctrl+Alt+T'
    $script:hwndSource = $null
    $script:hwndHook = $null

    function Format-TokenCompact([double]$value) {
        if ($value -ge 100000000) { return ('{0:N2}M' -f ($value / 1000000.0)) }
        if ($value -ge 1000000) { return ('{0:N1}M' -f ($value / 1000000.0)) }
        if ($value -ge 1000) { return ('{0:N1}K' -f ($value / 1000.0)) }
        return ('{0:N0}' -f $value)
    }

    function Format-Money([string]$currency, $value) {
        $number = [double]$value
        if ($currency -eq 'CNY') { return ($yen + [string]::Format('{0:N2}', $number)) }
        if ($currency -eq 'USD') { return ('$' + [string]::Format('{0:N2}', $number)) }
        return ($currency + ' ' + [string]::Format('{0:N2}', $number))
    }

    function Format-Exact([double]$value) {
        return [string]::Format('{0:N0}', $value)
    }

    function Update-Position {
        if ($script:windowHandle -eq [IntPtr]::Zero) { return }

        $working = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
        $anchorLeft = $working.Left
        $anchorRight = $working.Right
        $anchorTop = $working.Top
        $anchorBottom = $working.Bottom
        $anchorHeight = $working.Height

        $codexProcessIds = @(
            Get-Process -Name 'ChatGPT' -ErrorAction SilentlyContinue |
                ForEach-Object { [int]$_.Id }
        )
        $codexWindow = [CodexTokenDockNative]::FindLargestVisibleWindow([int[]]$codexProcessIds)
        if ($codexWindow -ne [IntPtr]::Zero) {
            $mainRect = New-Object CodexTokenDockNative+RECT
            if ([CodexTokenDockNative]::GetWindowRect($codexWindow, [ref]$mainRect)) {
                $anchorLeft = $mainRect.Left
                $anchorRight = $mainRect.Right
                $anchorTop = [Math]::Max($mainRect.Top, $working.Top)
                $anchorBottom = [Math]::Min($mainRect.Bottom, $working.Bottom)
                $anchorHeight = [Math]::Max(1, $anchorBottom - $anchorTop)
            }
        }

        $ownRect = New-Object CodexTokenDockNative+RECT
        [CodexTokenDockNative]::GetWindowRect($script:windowHandle, [ref]$ownRect) | Out-Null
        $ownWidth = $ownRect.Right - $ownRect.Left
        $ownHeight = $ownRect.Bottom - $ownRect.Top
        $gap = 12
        if ($script:dockMode -eq 'right') {
            $x = [int]($anchorRight - $ownWidth - $gap)
            $y = [int]($anchorTop + ($anchorHeight - $ownHeight) / 2)
        } else {
            $x = [int](($anchorLeft + $anchorRight - $ownWidth) / 2)
            $y = [int]($anchorBottom - $ownHeight - $gap)
        }
        $x = [Math]::Max($working.Left + 8, [Math]::Min($x, $working.Right - $ownWidth - 8))
        $y = [Math]::Max($working.Top + 8, [Math]::Min($y, $working.Bottom - $ownHeight - 8))

        [CodexTokenDockNative]::SetWindowPos(
            $script:windowHandle,
            [IntPtr](-1),
            $x,
            $y,
            0,
            0,
            0x0001 -bor 0x0004 -bor 0x0010) | Out-Null
    }

    function Set-Expanded([bool]$value) {
        $script:expanded = $value
        $window.Width = 500
        if ($value) {
            $ui.CompactView.Visibility = [System.Windows.Visibility]::Collapsed
            $ui.ExpandedView.Visibility = [System.Windows.Visibility]::Visible
            $window.Height = 174
        } else {
            $ui.ExpandedView.Visibility = [System.Windows.Visibility]::Collapsed
            $ui.CompactView.Visibility = [System.Windows.Visibility]::Visible
            $window.Height = 34
        }
        $window.UpdateLayout()
        $window.Dispatcher.BeginInvoke(
            [Action]{ Update-Position },
            [System.Windows.Threading.DispatcherPriority]::Loaded) | Out-Null
    }

    function Set-DockMode([string]$mode) {
        $script:dockMode = if ($mode -eq 'right') { 'right' } else { 'bottom' }
        if ($script:dockMode -eq 'right') {
            $script:expanded = $false
            $ui.CompactView.Visibility = [System.Windows.Visibility]::Collapsed
            $ui.ExpandedView.Visibility = [System.Windows.Visibility]::Collapsed
            $ui.RightView.Visibility = [System.Windows.Visibility]::Visible
            $window.Width = 216
            $window.Height = 310
            $window.UpdateLayout()
            $window.Dispatcher.BeginInvoke(
                [Action]{ Update-Position },
                [System.Windows.Threading.DispatcherPriority]::Loaded) | Out-Null
        } else {
            $ui.RightView.Visibility = [System.Windows.Visibility]::Collapsed
            Set-Expanded $false
        }
    }

    function Set-StatusBrush($dot, $brush) {
        $dot.Fill = $brush
        if ($ui.ExpStatusDot) { $ui.ExpStatusDot.Fill = $brush }
        if ($ui.RightStatusDot) { $ui.RightStatusDot.Fill = $brush }
    }

    function Toggle-DockVisibility {
        if ($window.IsVisible) {
            $window.Hide()
        } else {
            $window.Show()
            Update-Position
            Update-Status
        }
    }

    function Update-Status {
        try {
            $status = Invoke-RestMethod -Uri $StatusUri -TimeoutSec 3
            $script:lastStatus = $status
            $balance = $status.balance
            $session = $status.session

            if ($balance -and ($balance.state -eq 'ok' -or $balance.state -eq 'stale')) {
                $money = Format-Money $balance.currency $balance.total
                $ui.CompactBalance.Text = $money
                $ui.ExpBalance.Text = $money
                $ui.RightBalance.Text = $money
                $meta = if ($balance.state -eq 'stale') { 'Using last balance' } else { 'Official API' }
                $ui.ExpBalanceMeta.Text = $meta
                $ui.RightBalanceMeta.Text = $meta
            } else {
                $ui.CompactBalance.Text = '--'
                $ui.ExpBalance.Text = '--'
                $ui.ExpBalanceMeta.Text = 'Balance unavailable'
                $ui.RightBalance.Text = '--'
                $ui.RightBalanceMeta.Text = 'Balance unavailable'
            }

            if ($session -and $session.state -eq 'ok' -and $session.tokens) {
                $tokens = $session.tokens
                $context = $session.context
                $total = [double]$tokens.total
                $contextRatio = [double]$context.ratio
                $cacheRatio = [double]$tokens.cacheHitRate

                $ui.CompactTokens.Text = Format-TokenCompact $total
                $ui.CompactContext.Text = ('{0:N1}%' -f ($contextRatio * 100))
                $ui.CompactCache.Text = ('{0:N1}%' -f ($cacheRatio * 100))

                $ui.ExpTokens.Text = Format-TokenCompact $total
                $ui.ExpTokensSub.Text = Format-Exact $total
                $ui.ExpContext.Text = ('{0:N1}%' -f ($contextRatio * 100))
                $ui.ExpContextSub.Text = (Format-TokenCompact ([double]$context.input)) + ' / ' + (Format-TokenCompact ([double]$context.window))
                $ui.ExpCache.Text = ('{0:N1}%' -f ($cacheRatio * 100))
                $ui.ExpOutput.Text = Format-TokenCompact ([double]$tokens.output)
                $ui.ExpOutputSub.Text = 'Reasoning ' + (Format-TokenCompact ([double]$tokens.reasoning))
                $ui.ExpInputs.Text = (Format-TokenCompact ([double]$tokens.cachedInput)) + ' / ' + (Format-TokenCompact ([double]$tokens.uncachedInput))

                $ui.RightTokens.Text = Format-TokenCompact $total
                $ui.RightTokensSub.Text = Format-Exact $total
                $ui.RightContext.Text = ('{0:N1}%' -f ($contextRatio * 100))
                $ui.RightContextSub.Text = (Format-TokenCompact ([double]$context.input)) + ' / ' + (Format-TokenCompact ([double]$context.window))
                $ui.RightCache.Text = ('{0:N1}%' -f ($cacheRatio * 100))
                $ui.RightOutput.Text = Format-TokenCompact ([double]$tokens.output)
                $ui.RightReasoning.Text = 'Reasoning ' + (Format-TokenCompact ([double]$tokens.reasoning))

                if ($session.estimate -and $session.estimate.lowOffPeak) {
                    $estimate = Format-Money $session.estimate.currency $session.estimate.lowOffPeak
                    $ui.ExpEstimate.Text = $estimate
                    $ui.RightEstimate.Text = $estimate
                } else {
                    $ui.ExpEstimate.Text = '--'
                    $ui.RightEstimate.Text = '--'
                }
            } else {
                foreach ($name in @('CompactTokens','CompactContext','CompactCache','ExpTokens','ExpContext','ExpCache','ExpOutput','ExpInputs','ExpEstimate','RightTokens','RightTokensSub','RightContext','RightContextSub','RightCache','RightOutput','RightEstimate')) {
                    $ui[$name].Text = '--'
                }
                $ui.RightReasoning.Text = 'Reasoning --'
            }

            if ($balance.state -eq 'ok') {
                Set-StatusBrush $ui.CompactStatusDot $green
            } else {
                Set-StatusBrush $ui.CompactStatusDot $amber
            }
            $ui.CompactLatency.Text = [DateTime]::Now.ToString('HH:mm')
            $ui.ExpUpdate.Text = 'Updated ' + [DateTime]::Now.ToString('HH:mm:ss')
            $ui.RightUpdate.Text = 'Ctrl+Alt+T  ' + [DateTime]::Now.ToString('HH:mm')
        } catch {
            Set-StatusBrush $ui.CompactStatusDot $amber
            $ui.CompactLatency.Text = 'offline'
            $ui.ExpUpdate.Text = 'Panel service offline - retrying'
            $ui.RightUpdate.Text = 'offline - retrying'
        }
    }

    $ui.ShellBorder.Cursor = [System.Windows.Input.Cursors]::Hand
    $ui.ShellBorder.Add_MouseLeftButtonUp({
        if ($script:dockMode -eq 'bottom') {
            Set-Expanded (-not $script:expanded)
        }
    })
    $ui.BottomModeButton.Add_Click({
        Set-DockMode 'right'
    })
    $ui.RightModeButton.Add_Click({
        Set-DockMode 'bottom'
    })
    $ui.RefreshMenuItem.Add_Click({
        try { Invoke-RestMethod -Uri $RefreshUri -Method Post -TimeoutSec 8 | Out-Null } catch {}
        Update-Status
    })
    $ui.ExpandMenuItem.Add_Click({
        if ($script:dockMode -eq 'right') {
            Set-DockMode 'bottom'
            Set-Expanded $true
        } else {
            Set-Expanded (-not $script:expanded)
        }
    })
    $ui.ExitMenuItem.Add_Click({
        $window.Close()
    })

    $window.Add_SourceInitialized({
        $helper = [System.Windows.Interop.WindowInteropHelper]::new($window)
        $script:windowHandle = $helper.Handle
        $script:hwndSource = [System.Windows.Interop.HwndSource]::FromHwnd($script:windowHandle)
        $script:hwndHook = [System.Windows.Interop.HwndSourceHook]{
            param([IntPtr]$hwnd, [int]$message, [IntPtr]$wParam, [IntPtr]$lParam, [ref]$handled)
            if ($message -eq 0x0312 -and $wParam.ToInt32() -eq $script:hotkeyId -and $script:hotkeyRegistered) {
                Toggle-DockVisibility
                $handled = $true
            }
            return [IntPtr]::Zero
        }
        $script:hwndSource.AddHook($script:hwndHook)

        # Ctrl+Alt+T. If another app takes it, use Ctrl+Shift+Alt+T.
        $script:hotkeyRegistered = [CodexTokenDockNative]::RegisterHotKey(
            $script:windowHandle,
            $script:hotkeyId,
            0x4003,
            0x54)
        if (-not $script:hotkeyRegistered) {
            $script:hotkeyLabel = 'Ctrl+Shift+Alt+T'
            $script:hotkeyRegistered = [CodexTokenDockNative]::RegisterHotKey(
                $script:windowHandle,
                $script:hotkeyId,
                0x4007,
                0x54)
        }
        Update-Position
    })

    $positionTimer = [System.Windows.Threading.DispatcherTimer]::new()
    $positionTimer.Interval = [TimeSpan]::FromMilliseconds(700)
    $positionTimer.Add_Tick({ Update-Position })

    $statusTimer = [System.Windows.Threading.DispatcherTimer]::new()
    $statusTimer.Interval = [TimeSpan]::FromSeconds(2)
    $statusTimer.Add_Tick({ Update-Status })

    $window.Add_Loaded({
        $positionTimer.Start()
        $statusTimer.Start()
        Update-Position
        Update-Status
        if ($StartRight) {
            Set-DockMode 'right'
        } elseif ($StartExpanded) {
            Set-Expanded $true
        }
    })
    $window.Add_Closed({
        $positionTimer.Stop()
        $statusTimer.Stop()
        if ($script:hwndSource -and $script:hwndHook) {
            $script:hwndSource.RemoveHook($script:hwndHook)
        }
        if ($script:hotkeyRegistered) {
            [CodexTokenDockNative]::UnregisterHotKey($script:windowHandle, $script:hotkeyId) | Out-Null
        }
    })

    $application = [System.Windows.Application]::new()
    $application.ShutdownMode = [System.Windows.ShutdownMode]::OnMainWindowClose
    $application.Run($window) | Out-Null
} catch {
    try {
        [System.IO.File]::WriteAllText($logPath, $_.ToString(), [System.Text.Encoding]::UTF8)
    } catch {}
    exit 1
}
