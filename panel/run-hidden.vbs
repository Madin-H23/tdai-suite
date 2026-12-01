' AI Console hidden launcher (scheduled task AI-Console)
' Runs start-service.cmd with zero window (cmd console would flash otherwise)
CreateObject("WScript.Shell").Run "cmd /c D:\Develop\tdai-panel\start-service.cmd", 0, False
